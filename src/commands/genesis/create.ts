import {
  initializeV2,
  findGenesisAccountV2Pda,
  WRAPPED_SOL_MINT,
} from '@metaplex-foundation/genesis'
import { setComputeUnitLimit } from '@metaplex-foundation/mpl-toolbox'
import { generateSigner, publicKey } from '@metaplex-foundation/umi'
import { Flags } from '@oclif/core'
import { confirm } from '@inquirer/prompts'
import ora from 'ora'

import { TransactionCommand } from '../../TransactionCommand.js'
import { generateExplorerUrl } from '../../explorers.js'
import { GENESIS_CREATE_COMPUTE_UNIT_LIMIT } from '../../lib/genesis/operations.js'
import { txSignatureToString } from '../../lib/util.js'
import umiSendAndConfirmTransaction from '../../lib/umi/sendAndConfirm.js'
import { retryContextFlags } from '../../lib/genesis/behaviors.js'
import { runApiWizard, runManualWizard, WizardContext, WizardLogger } from '../../lib/genesis/wizard.js'

// Funding modes for Genesis
const FUNDING_MODE = {
  NewMint: 0,    // Create a new mint (most common)
  Transfer: 1,   // Transfer existing tokens
} as const

export default class GenesisCreate extends TransactionCommand<typeof GenesisCreate> {
  static override description = `Create a new Genesis account for a token launch (TGE).

Genesis is a smart contract framework for Token Generation Events on Solana.
This command initializes a new Genesis account that will coordinate your token launch.

The Genesis account manages:
- Token supply and allocation
- Launch pools, auctions, and presales
- Integration with DEXs (Raydium, Meteora)

Funding Modes:
- new-mint: Creates a new token mint (default, most common)
- transfer: Uses an existing mint and transfers tokens from your wallet

Use --wizard for an interactive guided setup.`

  static override examples = [
    '$ mplx genesis create --wizard',
    '$ mplx genesis create --name "My Token" --symbol "MTK" --totalSupply 1000000000',
    '$ mplx genesis create --name "My Token" --symbol "MTK" --totalSupply 1000000000 --uri "https://example.com/metadata.json"',
    '$ mplx genesis create --name "My Token" --symbol "MTK" --totalSupply 1000000000 --quoteMint "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" --decimals 6',
    '$ mplx genesis create --name "My Token" --symbol "MTK" --totalSupply 1000000000 --fundingMode transfer --baseMint "ExistingMint123..."',
  ]

  static override flags = {
    wizard: Flags.boolean({
      description: 'Interactive guided setup wizard',
      default: false,
    }),
    name: Flags.string({
      char: 'n',
      description: 'Name of the token',
      required: false,
    }),
    symbol: Flags.string({
      char: 's',
      description: 'Symbol of the token (e.g., MTK)',
      required: false,
    }),
    totalSupply: Flags.string({
      description: 'Total supply of tokens (in base units, e.g., 1000000000 for 1B tokens with 9 decimals)',
      required: false,
    }),
    uri: Flags.string({
      char: 'u',
      description: 'URI for token metadata JSON',
      default: '',
    }),
    decimals: Flags.integer({
      char: 'd',
      description: 'Number of decimals for the token',
      default: 9,
    }),
    quoteMint: Flags.string({
      description: 'Quote token mint address (default: Wrapped SOL)',
      required: false,
    }),
    fundingMode: Flags.option({
      default: 'new-mint',
      description: 'Funding mode: new-mint (create new token) or transfer (use existing)',
      options: ['new-mint', 'transfer'] as const,
    })(),
    baseMint: Flags.string({
      description: 'Base token mint address (only used with fundingMode=transfer)',
      required: false,
    }),
    genesisIndex: Flags.integer({
      description: 'Genesis index (default: 0, increment if creating multiple launches for same mint)',
      default: 0,
    }),
    apiUrl: Flags.string({
      description: 'Genesis API base URL',
      default: 'https://api.metaplex.com',
      required: false,
    }),
  }

  static override usage = 'genesis create [FLAGS]'

  public async run() {
    const { flags } = await this.parse(GenesisCreate)

    if (flags.wizard) {
      return this.runWizard(flags)
    }

    // Non-wizard mode: validate required flags
    if (!flags.name) this.error('Missing required flag --name. Use --wizard for interactive setup.')
    if (!flags.symbol) this.error('Missing required flag --symbol. Use --wizard for interactive setup.')
    if (!flags.totalSupply) this.error('Missing required flag --totalSupply. Use --wizard for interactive setup.')

    const spinner = ora('Creating Genesis account...').start()

    try {
      // Determine funding mode
      const fundingMode = flags.fundingMode === 'transfer'
        ? FUNDING_MODE.Transfer
        : FUNDING_MODE.NewMint

      // Handle base mint
      let baseMint
      if (fundingMode === FUNDING_MODE.Transfer) {
        if (!flags.baseMint) {
          throw new Error('--baseMint is required when using fundingMode=transfer')
        }
        baseMint = publicKey(flags.baseMint)
      } else {
        // Generate a new mint signer for new-mint mode
        baseMint = generateSigner(this.context.umi)
      }

      // Handle quote mint (default to Wrapped SOL)
      const quoteMint = flags.quoteMint
        ? publicKey(flags.quoteMint)
        : WRAPPED_SOL_MINT

      // Parse and validate total supply
      if (!/^\d+$/.test(flags.totalSupply)) {
        this.error(`Invalid totalSupply "${flags.totalSupply}". Must be a non-negative integer string (e.g., "1000000000").`)
      }
      const totalSupply = BigInt(flags.totalSupply)

      // Build the initialize transaction
      const transaction = initializeV2(this.context.umi, {
        baseMint,
        quoteMint,
        authority: this.context.umi.identity,
        payer: this.context.payer,
        fundingMode,
        totalSupplyBaseToken: totalSupply,
        name: flags.name,
        symbol: flags.symbol,
        uri: flags.uri,
        decimals: flags.decimals,
        genesisIndex: flags.genesisIndex,
      }).prepend(
        setComputeUnitLimit(this.context.umi, { units: GENESIS_CREATE_COMPUTE_UNIT_LIMIT }),
      )

      const result = await umiSendAndConfirmTransaction(this.context.umi, transaction)

      // Get the base mint public key (either from generated signer or from flags)
      const baseMintPubkey = 'publicKey' in baseMint ? baseMint.publicKey : baseMint

      // Get the genesis account PDA
      const [genesisAccountPda] = findGenesisAccountV2Pda(this.context.umi, {
        baseMint: baseMintPubkey,
        genesisIndex: flags.genesisIndex,
      })

      const signature = txSignatureToString(result.transaction.signature as Uint8Array)
      const explorerUrl = generateExplorerUrl(
        this.context.explorer,
        this.context.chain,
        signature,
        'transaction'
      )

      spinner.succeed('Genesis account created successfully!')

      this.log('')
      this.logSuccess(`Genesis Account: ${genesisAccountPda}`)
      this.log(`Base Mint: ${baseMintPubkey}`)
      this.log(`Quote Mint: ${quoteMint}`)
      this.log(`Name: ${flags.name}`)
      this.log(`Symbol: ${flags.symbol}`)
      this.log(`Total Supply: ${flags.totalSupply}`)
      this.log(`Decimals: ${flags.decimals}`)
      this.log(`Funding Mode: ${flags.fundingMode}`)
      this.log('')
      this.log(`Transaction: ${signature}`)
      this.log('')
      this.log(explorerUrl)
      this.log('')
      this.log('Next steps:')
      this.log('  1. Add buckets to your Genesis account (launch pool, auction, presale, etc.)')
      this.log('  2. Configure your launch parameters')
      this.log('  3. Finalize the launch when ready')

      return {
        genesisAccount: String(genesisAccountPda),
        baseMint: String(baseMintPubkey),
        quoteMint: String(quoteMint),
        name: flags.name,
        symbol: flags.symbol,
        totalSupply: String(BigInt(flags.totalSupply)),
        decimals: flags.decimals,
        fundingMode: flags.fundingMode,
        signature,
        explorer: explorerUrl,
      }

    } catch (error) {
      spinner.fail('Failed to create Genesis account')
      throw error
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Wizard                                                             */
  /* ------------------------------------------------------------------ */

  private async runWizard(flags: { apiUrl?: string }) {
    this.log('')
    this.log('============================================')
    this.log('  Genesis Launch Wizard')
    this.log('============================================')
    this.log('')
    this.log('This wizard will guide you through creating a Genesis token launch.')
    this.log('Type "q" at any prompt to abort.')
    this.log('')

    const registerOnPlatform = await confirm({
      message: 'Register on the Metaplex platform? (creates a public launch page)',
      default: true,
    })

    const ctx: WizardContext = {
      umi: this.context.umi,
      identity: this.context.umi.identity,
      payer: this.context.payer,
      chain: this.context.chain,
      commitment: this.context.commitment,
      explorer: this.context.explorer,
      apiUrl: flags.apiUrl ?? 'https://api.metaplex.com',
      retryFlags: retryContextFlags(this.flags),
    }

    const logger: WizardLogger = {
      log: (msg: string) => this.log(msg),
      logSuccess: (msg: string) => this.logSuccess(msg),
      warn: (msg: string) => this.warn(msg),
      logJson: (obj: unknown) => this.logJson(obj),
    }

    if (registerOnPlatform) {
      return runApiWizard(ctx, logger)
    }

    return runManualWizard(ctx, logger)
  }
}
