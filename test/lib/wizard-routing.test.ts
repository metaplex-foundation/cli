import { expect } from 'chai'

import { SaleBucketBehavior } from '../../src/lib/genesis/behaviors.js'
import {
  RouteSaleBucketsDeps,
  WizardSaleBucket,
  bucketLoopExitBlocker,
  routeSaleBuckets,
} from '../../src/lib/genesis/wizard.js'

const GENESIS = 'GenesisAccount111111111111111111111111111111'
const UNLOCKED = { address: '11111111111111111111111111111111', label: 'Unlocked #0' }
const UNLOCKED_2 = { address: 'So11111111111111111111111111111111111111112', label: 'Unlocked #1' }
const POOL: WizardSaleBucket = { bucketPda: 'Pool1111', kind: 'launch-pool', label: 'Launch Pool #0' }
const THRESHOLD_POOL: WizardSaleBucket = { ...POOL, bucketPda: 'Pool2222', label: 'Launch Pool #1', threshold: '1000' }
const PRESALE: WizardSaleBucket = { bucketPda: 'Pre1111', kind: 'presale', label: 'Presale #0' }

const makeLogger = () => {
  const lines: string[] = []
  return { lines, logger: { log: (m: string) => lines.push(m), warn: (m: string) => lines.push(`WARN ${m}`) } }
}

const spinner = () => ({ fail() {}, start() {}, succeed() {} })

describe('genesis wizard sale bucket routing', () => {
  describe('bucketLoopExitBlocker', () => {
    it('lets the user finish with no sale buckets', () => {
      expect(bucketLoopExitBlocker(0, 0)).to.equal(undefined)
    })

    it('blocks finishing with a sale bucket but no unlocked bucket', () => {
      expect(bucketLoopExitBlocker(1, 0)).to.match(/Add an unlocked bucket/)
    })

    it('lets the user finish once an unlocked bucket exists', () => {
      expect(bucketLoopExitBlocker(2, 1)).to.equal(undefined)
    })
  })

  describe('routeSaleBuckets', () => {
    it('routes each sale bucket 100% to the chosen bucket', async () => {
      const calls: { behaviors: SaleBucketBehavior[]; bucket: string; kind: string }[] = []
      const prompts: { hasThreshold: boolean; label: string }[] = []
      const deps: RouteSaleBucketsDeps = {
        async prompt(label, _destinations, hasThreshold) {
          prompts.push({ hasThreshold, label })
          return hasThreshold
            ? { failureDestination: UNLOCKED_2.address, quoteDestination: UNLOCKED.address }
            : { quoteDestination: UNLOCKED.address }
        },
        async setBehaviors(kind, bucket, behaviors) {
          calls.push({ behaviors, bucket, kind })
          return 'sig'
        },
        spinner,
      }
      const { logger } = makeLogger()

      const ok = await routeSaleBuckets(GENESIS, [POOL, THRESHOLD_POOL, PRESALE], [UNLOCKED, UNLOCKED_2], logger, deps)

      expect(ok).to.equal(true)
      expect(prompts).to.deep.equal([
        { hasThreshold: false, label: 'Launch Pool #0' },
        { hasThreshold: true, label: 'Launch Pool #1' },
        { hasThreshold: false, label: 'Presale #0' },
      ])
      expect(calls.map((c) => [c.kind, c.bucket])).to.deep.equal([
        ['launch-pool', 'Pool1111'],
        ['launch-pool', 'Pool2222'],
        ['presale', 'Pre1111'],
      ])
      expect(calls[0].behaviors.map((b) => [b.__kind, String(b.destinationBucket), b.percentageBps])).to.deep.equal([
        ['SendQuoteTokenPercentage', UNLOCKED.address, 10_000],
      ])
      expect(calls[1].behaviors.map((b) => [b.__kind, String(b.destinationBucket), b.percentageBps])).to.deep.equal([
        ['SendQuoteTokenPercentage', UNLOCKED.address, 10_000],
        ['ReallocateBaseTokensOnFailure', UNLOCKED_2.address, 10_000],
      ])
    })

    it('fails without an unlocked bucket and says how to fix each sale bucket', async () => {
      const deps: RouteSaleBucketsDeps = {
        async prompt() { throw new Error('should not prompt') },
        async setBehaviors() { throw new Error('should not send') },
        spinner,
      }
      const { lines, logger } = makeLogger()

      const ok = await routeSaleBuckets(GENESIS, [THRESHOLD_POOL], [], logger, deps)

      expect(ok).to.equal(false)
      const out = lines.join('\n')
      expect(out).to.include(`mplx genesis bucket add-unlocked ${GENESIS}`)
      expect(out).to.include(`set-behaviors ${GENESIS} --bucket Pool2222 --endBehavior <UNLOCKED_BUCKET>:10000 --failureReallocation <UNLOCKED_BUCKET>:10000`)
    })

    it('keeps going after a failed transaction and prints a working retry command', async () => {
      const deps: RouteSaleBucketsDeps = {
        prompt: async () => ({ quoteDestination: UNLOCKED.address }),
        async setBehaviors(_kind, bucket) {
          if (bucket === POOL.bucketPda) throw new Error('blockhash expired')
          return 'sig'
        },
        spinner,
      }
      const { lines, logger } = makeLogger()

      const ok = await routeSaleBuckets(GENESIS, [POOL, PRESALE], [UNLOCKED], logger, deps)

      expect(ok).to.equal(false)
      const out = lines.join('\n')
      expect(out).to.include('blockhash expired')
      expect(out).to.include(`Retry with: mplx genesis bucket set-behaviors ${GENESIS} --bucket Pool1111 --endBehavior ${UNLOCKED.address}:10000`)
      expect(out).to.not.include('Pre1111')
    })

    it('repeats the global flags in every printed fix', async () => {
      const deps: RouteSaleBucketsDeps = {
        prompt: async () => ({ quoteDestination: UNLOCKED.address }),
        async setBehaviors() { throw new Error('not confirmed') },
        spinner,
      }
      const flags = ['--keypair', 'k.json', '--rpc', "'<YOUR_RPC_URL>'"]
      const suffix = ` --keypair k.json --rpc '<YOUR_RPC_URL>'`

      const retry = makeLogger()
      await routeSaleBuckets(GENESIS, [POOL], [UNLOCKED], retry.logger, deps, flags)
      expect(retry.lines.join('\n')).to.include(`--endBehavior ${UNLOCKED.address}:10000${suffix}`)

      const fix = makeLogger()
      await routeSaleBuckets(GENESIS, [POOL], [], fix.logger, deps, flags)
      expect(fix.lines.join('\n')).to.include(`--endBehavior <UNLOCKED_BUCKET>:10000${suffix}`)
      expect(fix.lines.join('\n')).to.include(`add-unlocked ${GENESIS} ...${suffix}, then`)
    })
  })
})
