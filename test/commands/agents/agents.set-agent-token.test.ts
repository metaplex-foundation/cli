import { expect } from 'chai'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CLI_PATH, KEYPAIR_PATH, TEST_RPC, runCli } from '../../runCli.js'
import { createGenesisAccount } from '../genesis/genesishelpers.js'
import { stripAnsi, extractAssetId, createRegisteredAgentWithoutUpload } from './agenthelpers.js'

const TEST_WALLET = 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx'

// runCli always passes -k, and an explicit keypair turns asset-signer mode off.
// This passes -c instead, so the active wallet comes from the config file.
const runCliWithConfig = (args: string[], configPath: string): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
        const child = spawn('node', [CLI_PATH, ...args, '-r', TEST_RPC, '-c', configPath], {
            stdio: ['ignore', 'pipe', 'pipe'],
        })

        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => { stdout += data.toString() })
        child.stderr.on('data', (data) => { stderr += data.toString() })
        child.on('error', reject)
        child.on('close', (code) => {
            if (code === 0) {
                resolve({ stdout, stderr })
            } else {
                reject(new Error(`Process failed with code ${code}\nstdout: ${stdout}\nstderr: ${stderr}`))
            }
        })
    })

// The wallet entries `mplx config wallets add <name> --asset <asset>` writes, with the agent wallet active.
const writeAssetSignerConfig = (assetId: string, signerPda: string): string => {
    const configPath = path.join(os.tmpdir(), `mplx-set-agent-token-test-${Date.now()}.json`)
    fs.writeFileSync(configPath, JSON.stringify({
        rpcUrl: TEST_RPC,
        keypair: KEYPAIR_PATH,
        activeWallet: 'agent',
        wallets: [
            { name: 'owner', address: TEST_WALLET, path: KEYPAIR_PATH },
            { name: 'agent', type: 'asset-signer', asset: assetId, address: signerPda, payer: 'owner' },
        ],
    }, null, 2))
    return configPath
}

describe('agents set-agent-token', () => {

    before(async () => {
        await runCli(['toolbox', 'sol', 'airdrop', '100', TEST_WALLET])
    })

    it('fails when args are missing', async () => {
        try {
            await runCli(['agents', 'set-agent-token'])
            expect.fail('Expected error')
        } catch (err: any) {
            expect(err.message).to.contain('Missing 2 required arg')
        }
    })

    it('fails when the asset has no agent identity', async () => {
        const { stdout: out, stderr: err, code } = await runCli([
            'core', 'asset', 'create', '--name', 'Unregistered Asset', '--uri', 'https://example.com/asset',
        ], ['\n'])
        expect(code).to.equal(0)

        const assetId = extractAssetId(stripAnsi(out + err))
        expect(assetId).to.be.ok

        try {
            await runCli(['agents', 'set-agent-token', assetId!, 'GNS1S5J5AspKXgpjz6SvKL66kPaKWAhaGRhCqPRxii2B'])
            expect.fail('Expected error')
        } catch (err: any) {
            expect(err.message).to.be.ok
        }
    })

    it('sets the agent token on a registered agent in asset-signer mode', async () => {
        const { assetId } = await createRegisteredAgentWithoutUpload()
        const { genesisAddress, baseMint } = await createGenesisAccount()

        const agentBefore = JSON.parse((await runCli(['agents', 'fetch', assetId, '--json'])).stdout)
        expect(agentBefore.agentToken).to.equal(null)

        const configPath = writeAssetSignerConfig(assetId, agentBefore.agentWallet)
        try {
            await runCliWithConfig(['agents', 'set-agent-token', assetId, genesisAddress], configPath)
        } finally {
            fs.unlinkSync(configPath)
        }

        const agentAfter = JSON.parse((await runCli(['agents', 'fetch', assetId, '--json'])).stdout)
        expect(agentAfter.agentToken).to.equal(baseMint)
    })
})
