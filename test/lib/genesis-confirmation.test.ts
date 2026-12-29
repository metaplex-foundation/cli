import { genesis } from '@metaplex-foundation/genesis'
import { mplToolbox, transferSol } from '@metaplex-foundation/mpl-toolbox'
import { createNoopSigner, generateSigner, publicKey, signerIdentity, sol, Umi } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import { expect } from 'chai'

import { parseEndBehaviors } from '../../src/lib/genesis/behaviors.js'
import { addLaunchPoolBucket, setSaleBucketBehaviors } from '../../src/lib/genesis/operations.js'
import { missingLaunchPoolSettings } from '../../src/lib/genesis/wizard.js'
import { requireConfirmed } from '../../src/lib/umi/requireConfirmed.js'
import umiSendAndConfirmTransaction from '../../src/lib/umi/sendAndConfirm.js'

const ADDRESS = publicKey('So11111111111111111111111111111111111111112')
const OK = { context: { slot: 5 }, value: { err: null } }
const FAILED = { context: { slot: 5 }, value: { err: { InstructionError: [0, { Custom: 12 }] } } }

/** Umi with no network: each sent transaction gets the next confirmation (an Error means the RPC rejects). */
const makeUmi = (confirmations: unknown[]) => {
  const umi: Umi = createUmi('http://127.0.0.1:1').use(mplToolbox()).use(genesis())
  umi.use(signerIdentity(generateSigner(umi)))
  const sent: unknown[] = []
  umi.rpc = {
    ...umi.rpc,
    async confirmTransaction() {
      const next = confirmations.shift()
      if (next instanceof Error) throw next
      return next
    },
    async getAccount(address: unknown) { return { exists: false, publicKey: address } },
    async getLatestBlockhash() { return { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 } },
    async getTransaction() { return null },
    async sendTransaction(tx: unknown) {
      sent.push(tx)
      return new Uint8Array(64).fill(sent.length)
    },
  } as unknown as Umi['rpc']
  return { sent, umi }
}

const rejection = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return (error as Error).message
  }

  throw new Error('Expected a rejection')
}

const setBehaviors = (umi: Umi) => setSaleBucketBehaviors(
  umi, umi.identity, umi.payer, ADDRESS, 'launch-pool', ADDRESS, parseEndBehaviors([`${ADDRESS}:10000`]),
)

const addPool = (umi: Umi) => addLaunchPoolBucket(umi, umi.identity, createNoopSigner(umi.payer.publicKey), ADDRESS, ADDRESS, ADDRESS, {
  allocation: '1000',
  bucketIndex: 0,
  claimEnd: '400',
  claimStart: '300',
  depositEnd: '200',
  depositStart: '100',
  minimumQuoteTokenThreshold: '1000',
})

describe('genesis transaction confirmation', () => {
  it('returns the signature of a confirmed behaviors transaction', async () => {
    expect(await setBehaviors(makeUmi([OK]).umi)).to.be.a('string').and.not.equal('')
  })

  it('rejects a behaviors transaction that failed on-chain', async () => {
    const message = await rejection(setBehaviors(makeUmi([FAILED]).umi))
    expect(message).to.match(/End behaviors transaction \w+ was not confirmed: .*"Custom":12/)
  })

  it('rejects a behaviors transaction that expired', async () => {
    const message = await rejection(setBehaviors(makeUmi([new Error('block height exceeded')]).umi))
    expect(message).to.match(/was not confirmed: Transaction not found/)
  })

  it('reports an on-chain failure as unconfirmed from the shared helper', async () => {
    const { umi } = makeUmi([FAILED])
    const tx = transferSol(umi, { amount: sol(1), destination: ADDRESS })
    const result = await umiSendAndConfirmTransaction(umi, tx)
    expect(result.confirmation?.confirmed).to.equal(false)
    expect(() => requireConfirmed(result, 'Test')).to.throw(/Test transaction/)
  })

  it('returns the bucket with extensionsError when only the extensions fail', async () => {
    const { sent, umi } = makeUmi([OK, FAILED])
    const result = await addPool(umi)
    expect(sent).to.have.length(2)
    expect(String(result.bucketPda)).to.not.equal('')
    expect((result.extensionsError as Error).message).to.match(/Extensions transaction \w+ was not confirmed/)
  })

  it('returns no extensionsError when both transactions confirm', async () => {
    expect((await addPool(makeUmi([OK, OK]).umi)).extensionsError).to.equal(undefined)
  })

  it('lists every requested setting as missing when the bucket cannot be read', async () => {
    const { umi } = makeUmi([])
    expect(await missingLaunchPoolSettings(umi, ADDRESS, { minimumQuoteTokenThreshold: '1', softCap: '2' }))
      .to.deep.equal(['minimum quote token threshold', 'soft cap'])
  })
})
