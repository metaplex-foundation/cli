import { expect } from 'chai'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { CLI_PATH } from '../../runCli.js'

// runCli appends -r and -k, which `mplx config` rejects as unknown flags.
const runConfig = async (configPath: string) => {
  const { stdout } = await promisify(execFile)('node', [CLI_PATH, 'config', '-c', configPath], {
    env: { ...process.env, NO_COLOR: '1' },
  })
  return stdout
}

const expectedOutput = (header: string, keypair: string) => `${header}

keypair: ${keypair}

payer: not set

rpcUrl: https://api.devnet.solana.com (default)

commitment: confirmed (default)

storage: (default)
  name: "irys"
  options: {}

wallets: not set

rpcs: not set

explorer: solanaExplorer (default)

activeWallet: not set

`

describe('config', () => {
  let dir: string

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mplx-config-test-'))
  })

  after(() => {
    fs.rmSync(dir, { force: true, recursive: true })
  })

  it('prints stored values unmarked and fills the rest from the defaults', async () => {
    const configPath = path.join(dir, 'config.json')
    fs.writeFileSync(configPath, JSON.stringify({ keypair: '/tmp/id.json' }))

    expect(await runConfig(configPath)).to.equal(expectedOutput(`Found config at: ${configPath}`, '/tmp/id.json'))
  })

  it('prints the same list when there is no config file', async () => {
    const configPath = path.join(dir, 'missing.json')

    expect(await runConfig(configPath)).to.equal(
      expectedOutput(`Config file not found at: ${configPath}, using defaults`, 'not set'),
    )
  })
})
