import { findUnlockedBucketV2Pda } from '@metaplex-foundation/genesis'
import { publicKey } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import { expect } from 'chai'
import { spawn } from 'node:child_process'

import { startDroppingRpc } from '../../droppingRpc'
import { CLI_PATH, KEYPAIR_PATH, TEST_RPC, runCli } from '../../runCli'
import { addUnlockedBucket, createGenesisAccount, getActiveClaimTimestamps, getGenesisTimestamps, stripAnsi } from './genesishelpers'

const TEST_WALLET = 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx'

/** Runs a command expected to fail; returns its output with ANSI codes and line wrapping removed. */
const runCliFailure = async (args: string[], rpcUrl?: string): Promise<string> => {
    try {
        await runCli(args, undefined, { rpcUrl })
    } catch (error) {
        return stripAnsi(String(error)).replaceAll(/[\s›]+/g, ' ')
    }

    throw new Error(`Expected "${args.slice(0, 3).join(' ')}" to fail`)
}

const DOWN = '\u001B[B'

/**
 * Runs the interactive wizard, answering each prompt once its text appears.
 * Prompts must appear in the given order. `before` runs just before answering.
 */
type WizardAnswer = [prompt: string, answer: string, before?: () => void]

const runWizard = (answers: WizardAnswer[], rpcUrl = TEST_RPC): Promise<string> => new Promise((resolve, reject) => {
    const child = spawn('node', [CLI_PATH, 'genesis', 'create', '--wizard', '-r', rpcUrl, '-k', KEYPAIR_PATH])
    const pending = [...answers]
    let output = ''
    let unread = ''
    let answered: string | undefined
    // A prompt that never appears would otherwise keep the process, and mocha, alive.
    const timer = setTimeout(() => child.kill(), 110_000)
    const onData = (data: Buffer) => {
        output += data
        unread += stripAnsi(String(data))
        // Menus redraw their text on every key, so wait for the answered line
        // (✔) before looking for the next prompt.
        if (answered) {
            const done = unread.indexOf('✔')
            if (done === -1 || !unread.includes(answered, done)) return
            unread = unread.slice(unread.indexOf(answered, done) + answered.length)
            answered = undefined
        }

        if (pending.length === 0 || !unread.includes(pending[0][0])) return
        const [prompt, answer, before] = pending.shift()!
        before?.()
        answered = prompt
        unread = ''
        // Let the prompt attach its key listener before typing.
        setTimeout(() => child.stdin.write(`${answer}\n`), 200)
    }

    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', reject)
    child.on('close', code => {
        clearTimeout(timer)
        const text = stripAnsi(output).replaceAll(/[\s›]+/g, ' ')
        if (code === 0 && pending.length === 0) resolve(text)
        else reject(new Error(`Wizard exited with ${code}, waiting for "${pending[0]?.[0]}":\n${text}`))
    })
})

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

        it('repeats the RPC and keypair in the retry command when setting behaviors fails', async () => {
            // Too many behaviors for one transaction, so the bucket is created and the second step fails.
            const { genesisAddress } = await createGenesisAccount({ name: 'Retry Token', symbol: 'RTY' })
            const { bucketAddress } = await addUnlockedBucket(genesisAddress, TEST_WALLET, { allocation: '0', ...claim })
            const behaviors = Array.from({ length: 50 }, () => ['--endBehavior', `${bucketAddress}:200`]).flat()
            const out = await runCliFailure([...launchPoolArgs(genesisAddress), ...behaviors])
            expect(out).to.contain(`set-behaviors ${genesisAddress} --bucket`)
            expect(out.replaceAll(' ', '')).to.contain(`--keypair${KEYPAIR_PATH}--rpc${TEST_RPC}`)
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

    describe('wizard launch pool whose extensions fail', () => {
        it('still tracks, routes and warns about the pool', async () => {
            const out = await runWizard([
                ['Register on the Metaplex platform?', 'n'],
                ['Token name:', 'Wizard Token'],
                ['Token symbol:', 'WIZ'],
                ['Total supply', '1000000000'],
                ['Decimals:', ''],
                ['Token metadata URI', ''],
                ['Funding mode:', ''],
                ['Use a custom quote token?', 'n'],
                ['Add a bucket:', ''],
                ['Token allocation for this launch pool', '1000000000'],
                ['Bucket index:', ''],
                ['Deposit start', timestamps.depositStart],
                ['Deposit end', timestamps.depositEnd],
                ['Claim start', timestamps.claimStart],
                ['Claim end', timestamps.claimEnd],
                ['Add optional extensions', 'y'],
                // The program rejects a zero minimum deposit, after the bucket is created.
                ['Minimum deposit amount', '0'],
                ['Maximum deposit limit', ''],
                ['Minimum quote token threshold', '1000'],
                ['Soft cap', ''],
                // Done is refused: the pool exists, so it needs an unlocked bucket.
                ['Add a bucket:', `${DOWN}${DOWN}${DOWN}`],
                ['Add a bucket:', `${DOWN}${DOWN}`],
                ['Recipient wallet address:', TEST_WALLET],
                ['Token allocation', '0'],
                ['Bucket index:', ''],
                ['Claim start', claim.claimStart],
                ['Claim end', claim.claimEnd],
                ['Add a bucket:', `${DOWN}${DOWN}${DOWN}`],
                ['Launch Pool #0: which bucket', ''],
                ['if the minimum raise is not met', ''],
                ['Finalize the Genesis account now?', 'y'],
                ['Register this launch on the Metaplex platform?', 'n'],
            ])

            expect(out).to.contain('Launch pool bucket added, but setting its optional settings failed')
            expect(out).to.contain('was created without: minimum deposit, minimum quote token threshold')
            expect(out).to.contain('Add an unlocked bucket')
            expect(out).to.contain('Finalizing locks the launch without them')
            // The default is now No.
            expect(out).to.match(/Finalize the Genesis account now\? \(y\/N\)/)
            expect(out).to.contain('Genesis account finalized!')
        }).timeout(120_000)
    })

    describe('transactions that never land', () => {
        let rpc: Awaited<ReturnType<typeof startDroppingRpc>>
        let genesis: string
        let unlocked: string

        before(async () => {
            ({ genesisAddress: genesis } = await createGenesisAccount({ name: 'Dropped Token', symbol: 'DRP' }))
            ;({ bucketAddress: unlocked } = await addUnlockedBucket(genesis, TEST_WALLET, { allocation: '0', ...claim }))
            rpc = await startDroppingRpc()
        })

        after(() => rpc?.close())

        const expectNotConfirmed = async (args: string[]) => {
            rpc.state.dropped = 0
            rpc.state.dropping = true
            const out = await runCliFailure(args, rpc.url)
            expect(out).to.contain('was not confirmed')
            // Nothing is sent after the first transaction failed.
            expect(rpc.state.dropped).to.equal(1)
            return out
        }

        it('add-launch-pool fails without claiming the bucket exists', async () => {
            const out = await expectNotConfirmed([...launchPoolArgs(genesis), '--endBehavior', `${unlocked}:10000`])
            expect(out).to.not.contain('Bucket created')
            expect(out).to.not.contain('Retry with')
        })

        it('add-presale fails without claiming the bucket exists', async () => {
            const args = launchPoolArgs(genesis)
            args[2] = 'add-presale'
            const out = await expectNotConfirmed([...args, '--quoteCap', '1000000000', '--bucketIndex', '0', '--endBehavior', `${unlocked}:10000`])
            expect(out).to.not.contain('Bucket created')
            expect(out).to.not.contain('Retry with')
        })

        it('add-unlocked fails', async () => {
            const out = await expectNotConfirmed([
                'genesis', 'bucket', 'add-unlocked', genesis, '--recipient', TEST_WALLET, '--allocation', '0', '--bucketIndex', '1',
                '--claimStart', claim.claimStart, '--claimEnd', claim.claimEnd,
            ])
            expect(out).to.not.contain('added successfully')
        })

        it('finalize fails', async () => {
            const out = await expectNotConfirmed(['genesis', 'finalize', genesis])
            expect(out).to.not.contain('Status: Finalized')
        })

        it('create fails', async () => {
            const out = await expectNotConfirmed([
                'genesis', 'create', '--name', 'Dropped', '--symbol', 'DRP', '--totalSupply', '1000000000', '--uri', 'https://example.com/t.json',
            ])
            expect(out).to.not.contain('created successfully')
        })

        it('the wizard does not track a pool that was never created, and reports a failed finalize', async () => {
            const drop = (dropping: boolean) => () => { rpc.state.dropping = dropping }
            rpc.state.dropping = false
            const pool = (index: string, last: () => void): WizardAnswer[] => [
                ['Token allocation for this launch pool', '1000000000'],
                ['Bucket index:', index],
                ['Deposit start', timestamps.depositStart],
                ['Deposit end', timestamps.depositEnd],
                ['Claim start', timestamps.claimStart],
                ['Claim end', timestamps.claimEnd],
                ['Add optional extensions', 'n', last],
            ]
            const out = await runWizard([
                ['Register on the Metaplex platform?', 'n'],
                ['Token name:', 'Dropped Wizard'],
                ['Token symbol:', 'DRW'],
                ['Total supply', '1000000000'],
                ['Decimals:', ''],
                ['Token metadata URI', ''],
                ['Funding mode:', ''],
                ['Use a custom quote token?', 'n'],
                ['Add a bucket:', ''],
                ...pool('', drop(true)),
                // Nothing was created, so the next pool is offered index 0 again.
                ['Add a bucket:', '', drop(false)],
                ...pool('', drop(false)),
                ['Add a bucket:', `${DOWN}${DOWN}`],
                ['Recipient wallet address:', TEST_WALLET],
                ['Token allocation', '0'],
                ['Bucket index:', ''],
                ['Claim start', claim.claimStart],
                ['Claim end', claim.claimEnd],
                ['Add a bucket:', `${DOWN}${DOWN}${DOWN}`],
                ['Launch Pool #0: which bucket', ''],
                ['Finalize the Genesis account now?', 'y', drop(true)],
                ['Register this launch on the Metaplex platform?', 'n'],
            ], rpc.url)

            expect(out).to.contain('Failed to add launch-pool bucket')
            expect(out.match(/Launch pool bucket added:/g)).to.have.length(1)
            expect(out).to.contain('Failed to finalize Genesis account')
            expect(out).to.not.contain('Genesis account finalized!')
            // Warnings wrap, which can split the signature.
            expect(out).to.match(/Finalize transaction [\w ]+ was not confirmed/)
            expect(out).to.contain('Finalized: No')
            const followUp = out.slice(out.indexOf('You can finalize later with:')).replaceAll(' ', '')
            expect(followUp).to.match(/^Youcanfinalizelaterwith:mplxgenesisfinalize\w+--keypair/)
            expect(followUp).to.contain(`--keypair${KEYPAIR_PATH}--rpc${rpc.url}`)
        }).timeout(120_000)
    })
})
