import { expect } from 'chai'

import { ConfigJson, DEFAULT_CONFIG, consolidateConfigs, getConfigRows } from '../../src/lib/Context.js'

const rowFor = (key: keyof ConfigJson, stored: ConfigJson) =>
  getConfigRows(stored, DEFAULT_CONFIG).find((row) => row.key === key)

describe('getConfigRows', () => {
  it('lists every key in CONFIG_KEYS order when nothing is stored', () => {
    expect(getConfigRows({}, DEFAULT_CONFIG)).to.deep.equal([
      { key: 'keypair', source: 'unset', value: undefined },
      { key: 'payer', source: 'unset', value: undefined },
      { key: 'rpcUrl', source: 'default', value: DEFAULT_CONFIG.rpcUrl },
      { key: 'commitment', source: 'default', value: DEFAULT_CONFIG.commitment },
      { key: 'storage', source: 'default', value: DEFAULT_CONFIG.storage },
      { key: 'wallets', source: 'unset', value: undefined },
      { key: 'rpcs', source: 'unset', value: undefined },
      { key: 'explorer', source: 'default', value: DEFAULT_CONFIG.explorer },
      { key: 'activeWallet', source: 'unset', value: undefined },
    ])
  })

  it('takes a stored value over its default', () => {
    const rpcUrl = 'http://127.0.0.1:8899'

    expect(rowFor('rpcUrl', { rpcUrl })).to.deep.equal({ key: 'rpcUrl', source: 'file', value: rpcUrl })
  })

  it('uses the default for a key readConfig returns as undefined', () => {
    // readConfig returns every key and sets the ones the file leaves out to undefined.
    expect(rowFor('rpcUrl', { rpcUrl: undefined })).to.deep.equal({
      key: 'rpcUrl',
      source: 'default',
      value: DEFAULT_CONFIG.rpcUrl,
    })
  })

  it('reports a key with no default as unset until it is stored', () => {
    const keypair = '/tmp/id.json'

    expect(rowFor('keypair', {})).to.deep.equal({ key: 'keypair', source: 'unset', value: undefined })
    expect(rowFor('keypair', { keypair })).to.deep.equal({ key: 'keypair', source: 'file', value: keypair })
  })

  it('keeps a stored empty string, because the CLI uses it over the default', () => {
    const stored = { rpcUrl: '' }

    expect(rowFor('rpcUrl', stored)).to.deep.equal({ key: 'rpcUrl', source: 'file', value: '' })
    expect(consolidateConfigs(DEFAULT_CONFIG, stored).rpcUrl).to.equal('')
  })
})
