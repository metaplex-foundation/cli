import { Args } from '@oclif/core'
import ora from 'ora'

import { publicKey } from '@metaplex-foundation/umi'
import { generateExplorerUrl } from '../../explorers.js'
import { TransactionCommand } from '../../TransactionCommand.js'
import umiSendAndConfirmTransaction from '../../lib/umi/sendAndConfirm.js'
import { txSignatureToString } from '../../lib/util.js'
import { setAgentTokenV1 } from '@metaplex-foundation/mpl-agent-registry/dist/src/generated/identity/index.js'

export default class AgentsSetAgentToken extends TransactionCommand<typeof AgentsSetAgentToken> {
  static override description = `Link a Genesis token to a registered agent identity.

  Associates a Genesis token launch with the agent's on-chain identity by
  reading the base_mint from the Genesis account and storing it on the
  AgentIdentityV2 PDA.

  The authority must be the asset's Asset Signer PDA, so this command must
  be run in asset-signer mode. Configure with:
    mplx config wallets add my-agent --asset <ASSET>
    mplx config wallets set my-agent

  The agent token can only be set once per identity.
  `

  static override examples = [
    '$ mplx agents set-agent-token <agentAsset> <genesis-account>',
  ]

  static override usage = 'agents set-agent-token <agentAsset> <genesis-account>'

  static override args = {
    agentAsset: Args.string({ description: 'The agent\'s Core asset address', required: true }),
    genesis: Args.string({ description: 'The Genesis account address for the token launch', required: true }),
  }

  public async run(): Promise<unknown> {
    const { args } = await this.parse(AgentsSetAgentToken)
    const { umi, explorer, chain } = this.context

    const assetPk = publicKey(args.agentAsset)
    const genesisPk = publicKey(args.genesis)

    const spinner = ora('Setting agent token...').start()

    let result
    try {
      result = await umiSendAndConfirmTransaction(umi, setAgentTokenV1(umi, {
        asset: assetPk,
        genesisAccount: genesisPk,
      }))
    } catch (err) {
      spinner.fail('Failed to set agent token')
      throw err
    }

    const signature = txSignatureToString(result.transaction.signature as Uint8Array)

    spinner.succeed('Agent token set successfully')

    const explorerUrl = generateExplorerUrl(explorer, chain, signature, 'transaction')

    this.log(`--------------------------------
  Agent Asset: ${args.agentAsset}
  Genesis Account: ${args.genesis}
  Signature: ${signature}
  Explorer: ${explorerUrl}
--------------------------------`)

    return {
      agentAsset: args.agentAsset,
      genesisAccount: args.genesis,
      signature,
      explorer: explorerUrl,
    }
  }
}
