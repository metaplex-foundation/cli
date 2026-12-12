import { expect } from 'chai'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCli } from '../../runCli'
import { stripAnsi, createGenesisAccount, addLaunchPoolBucket } from './genesishelpers'

/** Return an ISO timestamp offset from now by the given number of seconds. */
function futureIso(offsetSeconds: number): string {
    return new Date(Date.now() + offsetSeconds * 1000).toISOString()
}

describe('genesis launch commands', () => {

    before(async () => {
        await runCli(["toolbox", "sol", "airdrop", "100", "TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx"])
        await new Promise(resolve => setTimeout(resolve, 10000))
        await runCli(['toolbox', 'sol', 'wrap', '50'])
    })

    describe('genesis launch create', () => {

        it('fails when all required flags are missing', async () => {
            try {
                await runCli(['genesis', 'launch', 'create'])
                expect.fail('Should have thrown an error for missing required flags')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('Missing required flag')
                expect(msg).to.contain('name')
                expect(msg).to.contain('symbol')
                expect(msg).to.contain('image')
            }
        })

        it('fails when depositStartTime is missing for launchpool', async () => {
            try {
                await runCli([
                    'genesis', 'launch', 'create',
                    '--name', 'My Token',
                    '--symbol', 'MTK',
                    '--image', 'https://gateway.irys.xyz/abc123',
                ])
                expect.fail('Should have thrown an error for missing depositStartTime')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('Missing required flag')
                expect(msg).to.contain('depositStartTime')
            }
        })

        // Flags always required by OCLIF (shared across launch types)
        const sharedRequiredFlags: Record<string, string[]> = {
            name: ['--name', 'My Token'],
            symbol: ['--symbol', 'MTK'],
            image: ['--image', 'https://gateway.irys.xyz/abc123'],
        }

        for (const omitted of Object.keys(sharedRequiredFlags)) {
            it(`fails when required flags are missing (no --${omitted})`, async () => {
                const cliInput = ['genesis', 'launch', 'create']
                for (const [key, pair] of Object.entries(sharedRequiredFlags)) {
                    if (key !== omitted) cliInput.push(...pair)
                }

                try {
                    await runCli(cliInput)
                    expect.fail('Should have thrown an error for missing required flag')
                } catch (error) {
                    expect((error as Error).message).to.contain('Missing required flag')
                    expect((error as Error).message).to.contain(omitted)
                }
            })
        }

        // Project-only flags validated at runtime (includes depositStartTime for launchpool)
        const projectOnlyFlags: Record<string, string[]> = {
            depositStartTime: ['--depositStartTime', futureIso(7 * 86400)],
            tokenAllocation: ['--tokenAllocation', '500000000'],
            raiseGoal: ['--raiseGoal', '200'],
            raydiumLiquidityBps: ['--raydiumLiquidityBps', '5000'],
            fundsRecipient: ['--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx'],
        }

        const allProjectFlags = { ...sharedRequiredFlags, ...projectOnlyFlags }

        for (const omitted of Object.keys(projectOnlyFlags)) {
            it(`fails for project launch when --${omitted} is missing`, async () => {
                const cliInput = ['genesis', 'launch', 'create']
                for (const [key, pair] of Object.entries(allProjectFlags)) {
                    if (key !== omitted) cliInput.push(...pair)
                }

                try {
                    await runCli(cliInput)
                    expect.fail('Should have thrown an error for missing project flag')
                } catch (error) {
                    expect((error as Error).message).to.contain(omitted)
                }
            })
        }

        it('fails with non-existent locked allocations file', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--name', 'My Token',
                '--symbol', 'MTK',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--tokenAllocation', '500000000',
                '--depositStartTime', futureIso(7 * 86400),
                '--raiseGoal', '200',
                '--raydiumLiquidityBps', '5000',
                '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                '--lockedAllocations', path.join(os.tmpdir(), 'nonexistent-file-12345.json'),
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for non-existent file')
            } catch (error) {
                expect((error as Error).message).to.contain('not found')
            }
        })

        it('fails when locked allocations file is not a JSON array', async () => {
            const tmpFile = path.join(os.tmpdir(), `test-bad-allocations-${process.pid}.json`)
            fs.writeFileSync(tmpFile, JSON.stringify({ notAnArray: true }))

            try {
                const cliInput = [
                    'genesis', 'launch', 'create',
                    '--name', 'My Token',
                    '--symbol', 'MTK',
                    '--image', 'https://gateway.irys.xyz/abc123',
                    '--tokenAllocation', '500000000',
                    '--depositStartTime', futureIso(7 * 86400),
                    '--raiseGoal', '200',
                    '--raydiumLiquidityBps', '5000',
                    '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                    '--lockedAllocations', tmpFile,
                ]

                await runCli(cliInput)
                expect.fail('Should have thrown an error for non-array allocations')
            } catch (error) {
                expect((error as Error).message).to.contain('must contain a JSON array')
            } finally {
                fs.unlinkSync(tmpFile)
            }
        })

        it('parses locked allocations file and reaches API call', async () => {
            const tmpFile = path.join(os.tmpdir(), `test-locked-allocations-${process.pid}.json`)
            fs.writeFileSync(tmpFile, JSON.stringify([
                {
                    name: 'Team',
                    recipient: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                    tokenAmount: 200000000,
                    vestingStartTime: futureIso(30 * 86400),
                    vestingDuration: { value: 1, unit: 'YEAR' },
                    unlockSchedule: 'MONTH',
                    cliff: {
                        duration: { value: 3, unit: 'MONTH' },
                        unlockAmount: 50000000,
                    },
                },
            ]))

            try {
                const cliInput = [
                    'genesis', 'launch', 'create',
                    '--name', 'My Token',
                    '--symbol', 'MTK',
                    '--image', 'https://gateway.irys.xyz/abc123',
                    '--tokenAllocation', '500000000',
                    '--depositStartTime', futureIso(30 * 86400),
                    '--raiseGoal', '200',
                    '--raydiumLiquidityBps', '5000',
                    '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                    '--lockedAllocations', tmpFile,
                ]

                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                // Should get past file parsing and validation, then fail at the API call
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            } finally {
                fs.unlinkSync(tmpFile)
            }
        })

        it('passes optional metadata flags and reaches API call', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--name', 'My Token',
                '--symbol', 'MTK',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--description', 'A test token with all metadata',
                '--website', 'https://example.com',
                '--twitter', 'https://x.com/testproject',
                '--telegram', 'https://t.me/testproject',
                '--tokenAllocation', '500000000',
                '--depositStartTime', futureIso(30 * 86400),
                '--raiseGoal', '200',
                '--raydiumLiquidityBps', '5000',
                '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                // Should get past flag parsing and validation (including metadata),
                // then fail at the API call
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            }
        })

        it('calls the Genesis API with valid flags (expects API error since API is not local)', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--name', 'My Token',
                '--symbol', 'MTK',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--tokenAllocation', '500000000',
                '--depositStartTime', futureIso(30 * 86400),
                '--raiseGoal', '200',
                '--raydiumLiquidityBps', '5000',
                '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                // The command should get past flag parsing and validation,
                // then fail at the API call
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            }
        })

        it.skip('bonding-curve launch requires only name, symbol, image (reaches API call)', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'My Meme',
                '--symbol', 'MEME',
                '--image', 'https://gateway.irys.xyz/abc123',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                // Should get past flag parsing (no launchpool-only flags needed),
                // then fail at the API call
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            }
        })

        it.skip('bonding-curve launch with optional flags reaches API call', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'My Meme',
                '--symbol', 'MEME',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--description', 'A bonding curve token for testing',
                '--twitter', 'https://x.com/mymeme',
                '--quoteMint', 'USDC',
                '--creatorFeeWallet', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                '--firstBuyAmount', '0.1',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            }
        })

        it.skip('bonding-curve launch with agent flags reaches API call', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'Agent Token',
                '--symbol', 'AGT',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--agentAsset', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                '--agentSetToken',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an API error (API not available on localnet)')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            }
        })

        it('bonding-curve launch rejects launchpool-only flags', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'My Meme',
                '--symbol', 'MEME',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--tokenAllocation', '500000000',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for disallowed flags')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('not allowed for bonding-curve')
                expect(msg).to.contain('--tokenAllocation')
            }
        })

        it('bonding-curve launch rejects depositStartTime', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'My Meme',
                '--symbol', 'MEME',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--depositStartTime', futureIso(30 * 86400),
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for disallowed flags')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('not allowed for bonding-curve')
                expect(msg).to.contain('--depositStartTime')
            }
        })

        it('rejects --agentSetToken without --agentAsset', async () => {
            const cliInput = [
                'genesis', 'launch', 'create',
                '--name', 'My Token',
                '--symbol', 'MTK',
                '--image', 'https://gateway.irys.xyz/abc123',
                '--depositStartTime', futureIso(7 * 86400),
                '--tokenAllocation', '500000000',
                '--raiseGoal', '200',
                '--raydiumLiquidityBps', '5000',
                '--fundsRecipient', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                '--agentSetToken',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for agentSetToken without agentAsset')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('--agentSetToken requires --agentAsset')
            }
        })
    })

    describe('genesis launch register', () => {

        it('fails when genesis account argument is missing', async () => {
            // Create a temp config file for the test
            const tmpConfig = path.join(os.tmpdir(), `test-launch-config-${process.pid}.json`)
            fs.writeFileSync(tmpConfig, JSON.stringify({
                wallet: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                token: { name: 'Test', symbol: 'TST', image: 'https://gateway.irys.xyz/abc' },
                launchType: 'launchpool',
                launch: {
                    launchpool: {
                        tokenAllocation: 500000000,
                        depositStartTime: futureIso(30 * 86400),
                        raiseGoal: 200,
                        raydiumLiquidityBps: 5000,
                        fundsRecipient: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                    },
                },
            }))

            try {
                const cliInput = [
                    'genesis', 'launch', 'register',
                    '--launchConfig', tmpConfig,
                ]

                await runCli(cliInput)
                expect.fail('Should have thrown an error for missing argument')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.satisfy(
                    (m: string) => m.includes('genesisAccount') || m.includes('Missing'),
                    'Expected error about missing genesisAccount argument'
                )
            } finally {
                fs.unlinkSync(tmpConfig)
            }
        })

        it('fails when --launchConfig is missing', async () => {
            const cliInput = [
                'genesis', 'launch', 'register',
                '11111111111111111111111111111111',
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for missing flag')
            } catch (error) {
                expect((error as Error).message).to.contain('Missing required flag')
                expect((error as Error).message).to.contain('launchConfig')
            }
        })

        it('fails with non-existent launch config file', async () => {
            const cliInput = [
                'genesis', 'launch', 'register',
                '11111111111111111111111111111111',
                '--launchConfig', path.join(os.tmpdir(), 'nonexistent-config-12345.json'),
            ]

            try {
                await runCli(cliInput)
                expect.fail('Should have thrown an error for non-existent file')
            } catch (error) {
                expect((error as Error).message).to.contain('not found')
            }
        })

        it('calls the Genesis API with valid input (expects API error since API is not local)', async () => {
            const tmpConfig = path.join(os.tmpdir(), `test-launch-config-register-${process.pid}.json`)
            fs.writeFileSync(tmpConfig, JSON.stringify({
                wallet: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                token: { name: 'Test', symbol: 'TST', image: 'https://gateway.irys.xyz/abc' },
                launchType: 'launchpool',
                launch: {
                    launchpool: {
                        tokenAllocation: 500000000,
                        depositStartTime: futureIso(30 * 86400),
                        raiseGoal: 200,
                        raydiumLiquidityBps: 5000,
                        fundsRecipient: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                    },
                },
            }))

            try {
                const cliInput = [
                    'genesis', 'launch', 'register',
                    '11111111111111111111111111111111',
                    '--launchConfig', tmpConfig,
                ]

                await runCli(cliInput)
                expect.fail('Should have thrown an API error')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            } finally {
                fs.unlinkSync(tmpConfig)
            }
        })

        it('rejects invalid launchType in config', async () => {
            const tmpConfig = path.join(os.tmpdir(), `test-launch-config-badtype-${process.pid}.json`)
            fs.writeFileSync(tmpConfig, JSON.stringify({
                wallet: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                token: { name: 'Test', symbol: 'TST', image: 'https://gateway.irys.xyz/abc' },
                launchType: 'invalid',
                launch: { depositStartTime: futureIso(30 * 86400) },
            }))

            try {
                await runCli([
                    'genesis', 'launch', 'register',
                    '11111111111111111111111111111111',
                    '--launchConfig', tmpConfig,
                ])
                expect.fail('Should have thrown a validation error')
            } catch (error) {
                const msg = (error as Error).message
                expect(msg).to.contain('must be "launchpool" or "bondingCurve"')
            } finally {
                fs.unlinkSync(tmpConfig)
            }
        })

        it('accepts bondingCurve launchType in config (expects API error since API is not local)', async () => {
            const tmpConfig = path.join(os.tmpdir(), `test-launch-config-meme-${process.pid}.json`)
            fs.writeFileSync(tmpConfig, JSON.stringify({
                wallet: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                token: { name: 'Meme', symbol: 'MEME', image: 'https://gateway.irys.xyz/abc' },
                launchType: 'bondingCurve',
                launch: {
                    creatorFeeWallet: 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx',
                },
            }))

            try {
                await runCli([
                    'genesis', 'launch', 'register',
                    '11111111111111111111111111111111',
                    '--launchConfig', tmpConfig,
                ])
                expect.fail('Should have thrown an API error')
            } catch (error) {
                // Should get past validation and fail at the API call
                const msg = (error as Error).message
                expect(msg).to.contain('Failed')
            } finally {
                fs.unlinkSync(tmpConfig)
            }
        })
    })

    describe('add-launch-pool with claimSchedule (createClaimSchedule)', () => {
        let genesisAddress: string

        before(async () => {
            const result = await createGenesisAccount({
                name: 'ClaimSchedule Test',
                symbol: 'CST',
                totalSupply: '1000000000',
                decimals: 9,
            })

            genesisAddress = result.genesisAddress
        })

        it('adds a launch pool bucket with claimSchedule', async () => {
            const now = Math.floor(Date.now() / 1000)
            const depositStart = (now - 3600).toString()
            const depositEnd = (now + 86400).toString()
            const claimStart = (now + 86400 + 1).toString()
            const claimEnd = (now + 86400 * 365).toString()

            const claimSchedule = JSON.stringify({
                startTime: now + 86400 + 1,
                endTime: now + 86400 * 100,
                period: 86400,
                cliffTime: now + 86400 + 1,
                cliffAmountBps: 1000,
            })

            const cliInput = [
                'genesis', 'bucket', 'add-launch-pool',
                genesisAddress,
                '--allocation', '1000000000',
                '--depositStart', depositStart,
                '--depositEnd', depositEnd,
                '--claimStart', claimStart,
                '--claimEnd', claimEnd,
                '--claimSchedule', claimSchedule,
                // Required since genesis#497; the destination only matters at finalize.
                '--endBehavior', `${genesisAddress}:10000`,
            ]

            const { stdout, stderr, code } = await runCli(cliInput)

            const cleanStderr = stripAnsi(stderr)
            const cleanStdout = stripAnsi(stdout)

            expect(code).to.equal(0)
            expect(cleanStderr).to.contain('Launch pool bucket added successfully')
            expect(cleanStdout).to.contain('Token Allocation: 1000000000')
        })

        it('fetches the bucket and verifies it was created', async () => {
            await new Promise(resolve => setTimeout(resolve, 2000))

            const { stdout, stderr, code } = await runCli([
                'genesis', 'bucket', 'fetch',
                genesisAddress,
                '--bucketIndex', '0',
            ])

            const cleanStderr = stripAnsi(stderr)
            const cleanStdout = stripAnsi(stdout)

            expect(code).to.equal(0)
            expect(cleanStderr).to.contain('Bucket fetched successfully')
            expect(cleanStdout).to.contain('Launch Pool Bucket')
            expect(cleanStdout).to.contain('Base Token Allocation: 1000000000')
        })
    })

    describe('transition uses triggerBehaviorsV2', () => {
        let genesisAddress: string

        before(async () => {
            const result = await createGenesisAccount({
                name: 'Transition Test',
                symbol: 'TRN',
                totalSupply: '1000000000',
                decimals: 9,
            })

            genesisAddress = result.genesisAddress

            const now = Math.floor(Date.now() / 1000)
            await addLaunchPoolBucket(genesisAddress, {
                allocation: '1000000000',
                depositStart: (now - 3600).toString(),
                depositEnd: (now + 86400).toString(),
                claimStart: (now + 86400 + 1).toString(),
                claimEnd: (now + 86400 * 365).toString(),
            })
        })

        it('transition invokes triggerBehaviorsV2 on-chain', async () => {
            // The transition command invokes triggerBehaviorsV2.
            // It will fail because the account is not finalized,
            // but the program log confirms the renamed function is called.
            try {
                await runCli([
                    'genesis', 'transition', genesisAddress,
                    '--bucketIndex', '0',
                ])
                expect.fail('Should have thrown an error since account is not finalized')
            } catch (error) {
                const msg = (error as Error).message
                // The program log shows "TriggerBehaviorsV2" confirming the rename works
                expect(msg).to.contain('TriggerBehaviorsV2')
            }
        })
    })
})
