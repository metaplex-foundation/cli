import { GENESIS_PROGRAM_ID, Key } from '@metaplex-foundation/genesis'
import { publicKey } from '@metaplex-foundation/umi'
import { expect } from 'chai'

import {
  checkBehaviorDestinations,
  finalizeErrorHint,
  parseEndBehaviors,
  parseFailureReallocations,
  retryContextFlags,
  setBehaviorsCommand,
  validateFailureReallocation,
  validateQuoteRouting,
} from '../../src/lib/genesis/behaviors.js'

const BUCKET_A = '11111111111111111111111111111111'
const BUCKET_B = 'So11111111111111111111111111111111111111112'

const genesisFailure = (hex: string) =>
  `Program ${GENESIS_PROGRAM_ID} failed: custom program error: ${hex}`

/** A fake RPC whose getAccounts returns `account` for every key. */
const rpcWith = (account: Record<string, unknown>) => ({
  rpc: {
    getAccounts: async (keys: unknown[]) => keys.map(() => account),
  } as never,
})

describe('genesis sale bucket behaviors', () => {
  describe('parseEndBehaviors', () => {
    it('builds SendQuoteTokenPercentage behaviors', () => {
      const [behavior] = parseEndBehaviors([`${BUCKET_A}:10000`])
      expect(behavior.__kind).to.equal('SendQuoteTokenPercentage')
      expect(behavior.percentageBps).to.equal(10_000)
      expect(String(behavior.destinationBucket)).to.equal(BUCKET_A)
    })

    it('rejects a malformed value', () => {
      expect(() => parseEndBehaviors([BUCKET_A])).to.throw(/Expected format/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:10000:1`])).to.throw(/Expected format/)
    })

    it('rejects out-of-range percentages', () => {
      expect(() => parseEndBehaviors([`${BUCKET_A}:0`])).to.throw(/between 1 and 10000/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:10001`])).to.throw(/between 1 and 10000/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:50.5`])).to.throw(/between 1 and 10000/)
    })

    it('rejects an invalid address', () => {
      expect(() => parseEndBehaviors(['not-a-key:10000'])).to.throw(/Invalid destination bucket address/)
    })
  })

  describe('validateQuoteRouting', () => {
    it('accepts routing that totals 10000', () => {
      expect(() => validateQuoteRouting(parseEndBehaviors([`${BUCKET_A}:8000`, `${BUCKET_B}:2000`]))).to.not.throw()
    })

    it('rejects missing routing', () => {
      expect(() => validateQuoteRouting([])).to.throw(/IncompleteQuoteRouting, 277/)
    })

    it('rejects routing that does not total 10000', () => {
      expect(() => validateQuoteRouting(parseEndBehaviors([`${BUCKET_A}:5000`]))).to.throw(/got 5000/)
    })
  })

  describe('validateFailureReallocation', () => {
    it('needs nothing without a threshold', () => {
      expect(() => validateFailureReallocation(undefined, [])).to.not.throw()
    })

    it('requires a failure reallocation with a threshold', () => {
      expect(() => validateFailureReallocation('100', [])).to.throw(/MissingFailureReallocationBehavior, 278/)
    })

    it('requires the failure reallocation to total 10000', () => {
      const partial = parseFailureReallocations([`${BUCKET_A}:9000`])
      expect(() => validateFailureReallocation('100', partial)).to.throw(/IncompleteFailureReallocation, 280/)
    })

    it('accepts a complete failure reallocation', () => {
      const full = parseFailureReallocations([`${BUCKET_A}:5000`, `${BUCKET_B}:5000`])
      expect(full[0].__kind).to.equal('ReallocateBaseTokensOnFailure')
      expect(() => validateFailureReallocation('100', full)).to.not.throw()
    })
  })

  describe('finalizeErrorHint', () => {
    it('explains Genesis codes 269 and 277-280 from the message or the logs', () => {
      expect(finalizeErrorHint(new Error(`Simulation failed.\n${genesisFailure('0x115')}`))).to.match(/IncompleteQuoteRouting/)
      expect(finalizeErrorHint(new Error(genesisFailure('0x10d')))).to.match(/InvalidBehaviorDestination/)
      const withLogs = Object.assign(new Error('The program [genesis] raised an error that is not recognized'), {
        logs: ['Program log: x', genesisFailure('0x116')],
      })
      expect(finalizeErrorHint(withLogs)).to.match(/MissingFailureReallocationBehavior/)
      expect(finalizeErrorHint(new Error(genesisFailure('0x118')))).to.match(/IncompleteFailureReallocation/)
      expect(finalizeErrorHint(new Error(genesisFailure('0x115')))).to.match(/set-behaviors/)
    })

    it('repeats the context flags in the suggested command', () => {
      expect(finalizeErrorHint(new Error(genesisFailure('0x115')), ['--keypair', 'k.json']))
        .to.include('"mplx genesis bucket set-behaviors <GENESIS> --bucket <BUCKET> ... --keypair k.json"')
    })

    it('does not suggest set-behaviors for 279, which is about claim schedule buckets', () => {
      const hint = finalizeErrorHint(new Error(genesisFailure('0x117')))
      expect(hint).to.match(/MissingCancelReallocationBehavior/)
      expect(hint).to.include('setClaimScheduleBucketV2Behaviors')
      expect(hint).to.not.include('set-behaviors')
    })

    it('ignores codes not raised by the Genesis program', () => {
      // Same number from another program in the transaction.
      expect(finalizeErrorHint(new Error(
        'Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x115',
      ))).to.equal(undefined)
      // Bare codes and "code: N" text are no longer matched.
      expect(finalizeErrorHint(new Error('custom program error: 0x115'))).to.equal(undefined)
      expect(finalizeErrorHint(new Error('request failed with code: 277'))).to.equal(undefined)
      expect(finalizeErrorHint(new Error('{"InstructionError":[0,{"Custom":277}]}'))).to.equal(undefined)
    })

    it('returns undefined for other Genesis errors', () => {
      expect(finalizeErrorHint(new Error(genesisFailure('0x1')))).to.equal(undefined)
      expect(finalizeErrorHint(new Error('something else'))).to.equal(undefined)
    })
  })

  describe('setBehaviorsCommand', () => {
    it('prints a set-behaviors command with every behavior', () => {
      const behaviors = [
        ...parseEndBehaviors([`${BUCKET_A}:8000`, `${BUCKET_B}:2000`]),
        ...parseFailureReallocations([`${BUCKET_A}:10000`]),
      ]
      expect(setBehaviorsCommand('GEN', 'POOL', behaviors)).to.equal(
        `mplx genesis bucket set-behaviors GEN --bucket POOL --endBehavior ${BUCKET_A}:8000 ` +
        `--endBehavior ${BUCKET_B}:2000 --failureReallocation ${BUCKET_A}:10000`,
      )
    })
  })

  describe('retryContextFlags', () => {
    it('is empty without overrides', () => {
      expect(retryContextFlags({})).to.deep.equal([])
    })

    it('keeps the config, keypair and payer paths, quoted for the shell', () => {
      expect(retryContextFlags({
        config: '/tmp/my config.json', keypair: 'usb://ledger?key=0', payer: "/tmp/it's.json",
      }).join(' ')).to.equal(
        String.raw`--config '/tmp/my config.json' --keypair 'usb://ledger?key=0' --payer '/tmp/it'\''s.json'`,
      )
    })

    it('prints known public RPC endpoints', () => {
      for (const rpc of ['http://127.0.0.1:8899', 'http://localhost:8899', 'https://api.devnet.solana.com/']) {
        expect(retryContextFlags({ rpc })).to.deep.equal(['--rpc', rpc])
      }
    })

    it('never prints an RPC URL that could hold an API key', () => {
      for (const rpc of [
        'https://devnet.helius-rpc.com/?api-key=SECRET',
        'https://SECRET.example-rpc.com',
        'https://example-rpc.com/v2/SECRET',
        'https://api.devnet.solana.com/?key=SECRET',
        'https://user:SECRET@api.devnet.solana.com',
        'http://localhost:8899/SECRET',
        'SECRET',
      ]) {
        expect(retryContextFlags({ rpc }), rpc).to.deep.equal(['--rpc', "'<YOUR_RPC_URL>'"])
      }
    })

    it('is appended to the retry command', () => {
      expect(setBehaviorsCommand('GEN', 'POOL', parseEndBehaviors([`${BUCKET_A}:10000`]), ['--keypair', 'k.json'])).to.equal(
        `mplx genesis bucket set-behaviors GEN --bucket POOL --endBehavior ${BUCKET_A}:10000 --keypair k.json`,
      )
    })
  })

  describe('checkBehaviorDestinations', () => {
    const GENESIS = publicKey(BUCKET_B)

    it('does nothing without behaviors', async () => {
      expect(await checkBehaviorDestinations(rpcWith({ exists: false }), GENESIS, [])).to.deep.equal([])
    })

    it('warns, once, about a destination that does not exist yet', async () => {
      const warnings = await checkBehaviorDestinations(
        rpcWith({ exists: false, publicKey: publicKey(BUCKET_A) }),
        GENESIS,
        parseEndBehaviors([`${BUCKET_A}:5000`, `${BUCKET_A}:5000`]),
      )
      expect(warnings).to.have.length(1)
      expect(warnings[0]).to.match(/--endBehavior destination .* does not exist yet/)
    })

    it('rejects an account not owned by Genesis', async () => {
      const err = await checkBehaviorDestinations(
        rpcWith({ data: new Uint8Array([Key.UnlockedBucketV2]), exists: true, owner: publicKey(BUCKET_A) }),
        GENESIS,
        parseEndBehaviors([`${BUCKET_A}:10000`]),
        ['--keypair', 'k.json'],
      ).catch((error: Error) => error)
      expect(String(err)).to.match(/is not an unlocked bucket/)
      expect(String(err)).to.include(`add-unlocked ${GENESIS} ... --keypair k.json"`)
    })

    it('rejects a failure reallocation to a non-unlocked bucket', async () => {
      const err = await checkBehaviorDestinations(
        rpcWith({ data: new Uint8Array([Key.RaydiumCpmmBucketV2]), exists: true, owner: GENESIS_PROGRAM_ID }),
        GENESIS,
        parseFailureReallocations([`${BUCKET_A}:10000`]),
      ).catch((error: Error) => error)
      expect(String(err)).to.match(/--failureReallocation destination .* is not an unlocked bucket/)
    })

    it('rejects a launch pool used as a quote destination', async () => {
      const err = await checkBehaviorDestinations(
        rpcWith({ data: new Uint8Array([Key.LaunchPoolBucketV2]), exists: true, owner: GENESIS_PROGRAM_ID }),
        GENESIS,
        parseEndBehaviors([`${BUCKET_A}:10000`]),
      ).catch((error: Error) => error)
      expect(String(err)).to.match(/is not an unlocked bucket or Raydium CPMM bucket or Raydium CLMM bucket/)
    })
  })
})
