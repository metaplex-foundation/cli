import { findUnlockedBucketV2Pda } from '@metaplex-foundation/genesis'
import { publicKey } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import { expect } from 'chai'

import { TEST_RPC, runCli } from '../../runCli'
import { addUnlockedBucket, createGenesisAccount, getActiveClaimTimestamps, getGenesisTimestamps, stripAnsi } from './genesishelpers'

const TEST_WALLET = 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx'

/** Runs a command expected to fail; returns its output with ANSI codes and line wrapping removed. */
const runCliFailure = async (args: string[]): Promise<string> => {
    try {
        await runCli(args)
    } catch (error) {
        return stripAnsi(String(error)).replaceAll(/[\s›]+/g, ' ')
    }

    throw new Error(`Expected "${args.slice(0, 3).join(' ')}" to fail`)
}

const finalize = async (genesis: string) => {
    const { code, stderr, stdout } = await runCli(['genesis', 'finalize', genesis])
    return { code, err: stripAnsi(stderr), out: stripAnsi(stdout) }
}

/**
 * End behaviors required by the deployed Genesis program (genesis#497):
 * a threshold launch pool needs --failureReallocation to finalize, and
 * set-behaviors recovers a bucket whose behaviors cannot finalize.
 */
describe('genesis sale bucket end behaviors', () => {
    let timestamps: Awaited<ReturnType<typeof getGenesisTimestamps>>
    let claim: Awaited<ReturnType<typeof getActiveClaimTimestamps>>

    const launchPoolArgs = (genesis: string) => [
        'genesis', 'bucket', 'add-launch-pool', genesis,
        '--allocation', '1000000000',
        '--depositStart', timestamps.depositStart,
        '--depositEnd', timestamps.depositEnd,
        '--claimStart', timestamps.claimStart,
        '--claimEnd', timestamps.claimEnd,
    ]

    before(async () => {
        await runCli(['toolbox', 'sol', 'airdrop', '20', TEST_WALLET])
        await new Promise(resolve => { setTimeout(resolve, 5000) })
        timestamps = await getGenesisTimestamps()
        claim = await getActiveClaimTimestamps()
    })

    describe('threshold launch pool', () => {
        let genesis: string
        let unlocked: string
        let pool: string

        before(async () => {
            ({ genesisAddress: genesis } = await createGenesisAccount({ name: 'Threshold Token', symbol: 'THR' }))
            ;({ bucketAddress: unlocked } = await addUnlockedBucket(genesis, TEST_WALLET, { allocation: '0', ...claim }))
        })

        it('refuses a threshold without --failureReallocation before sending a transaction', async () => {
            const out = await runCliFailure([
                ...launchPoolArgs(genesis),
                '--endBehavior', `${unlocked}:10000`,
                '--minimumQuoteTokenThreshold', '1000000000',
            ])
            expect(out).to.contain('MissingFailureReallocationBehavior, 278')
            expect(out).to.not.contain('Creating launch pool bucket')
        })

        it('refuses a destination that is not an unlocked bucket', async () => {
            const out = await runCliFailure([
                ...launchPoolArgs(genesis),
                // The Genesis account itself is owned by the program but is not a bucket.
                '--endBehavior', `${genesis}:10000`,
            ])
            expect(out).to.match(/--endBehavior destination \S+ is not an unlocked bucket/)
        })

        it('adds the threshold launch pool with --failureReallocation', async () => {
            const { code, stderr, stdout } = await runCli([
                ...launchPoolArgs(genesis),
                '--endBehavior', `${unlocked}:10000`,
                '--minimumQuoteTokenThreshold', '1000000000',
                '--failureReallocation', `${unlocked}:10000`,
            ])
            expect(code, stripAnsi(stderr)).to.equal(0)
            expect(stripAnsi(stderr)).to.contain('Launch pool bucket added successfully')
            pool = stripAnsi(stdout).match(/Bucket Address: ([\dA-Za-z]+)/)![1]
        })

        it('set-behaviors reads the threshold from chain and requires --failureReallocation', async () => {
            const out = await runCliFailure([
                'genesis', 'bucket', 'set-behaviors', genesis,
                '--bucket', pool,
                '--endBehavior', `${unlocked}:10000`,
            ])
            expect(out).to.contain('MissingFailureReallocationBehavior, 278')
        })

        it('finalizes the threshold launch', async () => {
            const { code, err, out } = await finalize(genesis)
            expect(code, err).to.equal(0)
            expect(out).to.contain('Status: Finalized')
        })
    })

    describe('recovering with set-behaviors', () => {
        let genesis: string
        let unlocked: string
        let pool: string

        before(async () => {
            ({ genesisAddress: genesis } = await createGenesisAccount({ name: 'Recover Token', symbol: 'REC' }))
            ;({ bucketAddress: unlocked } = await addUnlockedBucket(genesis, TEST_WALLET, { allocation: '0', ...claim }))
        })

        it('warns when the destination does not exist yet, and still adds the bucket', async () => {
            // Unlocked bucket index 1 is never created, so finalize will refuse this routing.
            const [missing] = findUnlockedBucketV2Pda(createUmi(TEST_RPC), { bucketIndex: 1, genesisAccount: publicKey(genesis) })
            const { code, stderr, stdout } = await runCli([...launchPoolArgs(genesis), '--endBehavior', `${missing}:10000`])
            expect(code, stripAnsi(stderr)).to.equal(0)
            expect(stripAnsi(stderr)).to.match(/does not exist yet/)
            pool = stripAnsi(stdout).match(/Bucket Address: ([\dA-Za-z]+)/)![1]
        })

        it('finalize fails with the InvalidBehaviorDestination hint', async () => {
            const out = await runCliFailure(['genesis', 'finalize', genesis])
            expect(out).to.contain('InvalidBehaviorDestination: a behavior destination is not a bucket')
            expect(out).to.contain('mplx genesis bucket set-behaviors')
        })

        it('set-behaviors fixes the routing', async () => {
            const { code, stderr, stdout } = await runCli([
                'genesis', 'bucket', 'set-behaviors', genesis,
                '--bucket', pool,
                '--endBehavior', `${unlocked}:10000`,
            ])
            expect(code, stripAnsi(stderr)).to.equal(0)
            expect(stripAnsi(stdout)).to.contain('Bucket Type: Launch Pool')
        })

        it('finalizes after the fix', async () => {
            const { code, err, out } = await finalize(genesis)
            expect(code, err).to.equal(0)
            expect(out).to.contain('Status: Finalized')
        })
    })
})
