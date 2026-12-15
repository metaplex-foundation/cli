import { expect } from 'chai'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { AddressInfo } from 'node:net'

import { CLI_PATH, KEYPAIR_PATH } from '../../runCli'

const REFUSAL = 'Agent token launches are no longer supported. Remove --agentAsset and --agentSetToken to launch from the wallet instead.'

// runCli appends -r TEST_RPC. These tests point both the RPC and the Genesis API
// at a local server that counts requests, so they need their own -r.
const runCliRaw = (args: string[]) =>
    new Promise<{ code: number; stdout: string }>((resolve, reject) => {
        const child = spawn('node', [CLI_PATH, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
        let stdout = ''
        child.stdout.on('data', (d) => { stdout += d.toString() })
        child.on('error', reject)
        child.on('close', (code) => resolve({ code: code ?? 0, stdout }))
    })

describe('genesis launch create agent flags', () => {
    let requests = 0
    let server: http.Server
    let serverUrl: string

    before(async () => {
        server = http.createServer((_req, res) => {
            requests += 1
            res.statusCode = 500
            res.end()
        })
        await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
        serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })

    after(() => {
        server.close()
    })

    beforeEach(() => {
        requests = 0
    })

    const agentFlags: Record<string, string[]> = {
        agentAsset: ['--agentAsset', 'TESTfCYwTPxME2cAnPcKvvF5xdPah3PY7naYQEP2kkx'],
        agentSetToken: ['--agentSetToken'],
    }

    for (const [name, flag] of Object.entries(agentFlags)) {
        it(`refuses --${name} before any network call`, async () => {
            // --json keeps the message on one line. The human-readable error wraps at 80 columns.
            const { code, stdout } = await runCliRaw([
                'genesis', 'launch', 'create',
                '--launchType', 'bonding-curve',
                '--name', 'Agent Token',
                '--symbol', 'AGT',
                '--image', 'https://gateway.irys.xyz/abc123',
                ...flag,
                '--apiUrl', serverUrl,
                '-r', serverUrl,
                '-k', KEYPAIR_PATH,
                '--json',
            ])

            expect(code).to.not.equal(0)
            expect(JSON.parse(stdout).error.message).to.equal(REFUSAL)
            expect(requests).to.equal(0)
        })
    }
})
