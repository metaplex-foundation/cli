import {
  createAndRegisterLaunch,
  registerLaunch,
  GenesisApiConfig,
  safeFetchGenesisAccountV2,
  safeFetchLaunchPoolBucketV2,
} from '@metaplex-foundation/genesis'
import { PublicKey, Umi, Signer, publicKey } from '@metaplex-foundation/umi'
import { confirm } from '@inquirer/prompts'
import ora from 'ora'

import { generateExplorerUrl, ExplorerType } from '../../explorers.js'
import { txSignatureToString, RpcChain } from '../util.js'
import {
  promptGenesisCreate,
  promptBucketChoice,
  promptLaunchPoolBucket,
  promptPresaleBucket,
  promptUnlockedBucket,
  promptSaleBucketRouting,
  RoutingDestination,
  promptLaunchWizard,
  promptRegisterLaunch,
} from './createGenesisWizardPrompt.js'
import {
  createGenesisAccount,
  addLaunchPoolBucket,
  addPresaleBucket,
  addUnlockedBucket,
  finalizeGenesis,
  setSaleBucketBehaviors,
} from './operations.js'
import {
  FULL_BPS,
  finalizeErrorHint,
  parseEndBehaviors,
  parseFailureReallocations,
  SaleBucketBehavior,
  setBehaviorsCommand,
  validateFailureReallocation,
  validateQuoteRouting,
} from './behaviors.js'
import { buildLaunchInput } from './launchApi.js'

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface WizardContext {
  umi: Umi
  identity: Signer
  payer: Signer | undefined
  chain: RpcChain
  commitment: string
  explorer: ExplorerType
  apiUrl: string
  /** Global flag overrides to repeat in printed retry commands (see retryContextFlags). */
  retryFlags?: string[]
}

export interface WizardLogger {
  log: (msg: string) => void
  logSuccess: (msg: string) => void
  warn: (msg: string) => void
  logJson: (obj: unknown) => void
}

export interface ApiWizardResult {
  genesisAccount: string
  mintAddress: string
  launchId: string
  launchLink: string
  signatures: string[]
}

export interface ManualWizardResult {
  genesisAccount: string
  baseMint: string
  quoteMint: string
  name: string
  symbol: string
  totalSupply: string
  decimals: number
  fundingMode: string
  buckets: number
  finalized: boolean
  registration?: {
    launchId: string
    launchLink: string
  }
}

/* ------------------------------------------------------------------ */
/*  API Wizard                                                         */
/* ------------------------------------------------------------------ */

export async function runApiWizard(
  ctx: WizardContext,
  logger: WizardLogger,
): Promise<ApiWizardResult> {
  const wizardResult = await promptLaunchWizard()

  const launchInput = buildLaunchInput(
    ctx.identity.publicKey.toString(),
    ctx.chain,
    {
      launchType: wizardResult.launchType,
      token: {
        name: wizardResult.name,
        symbol: wizardResult.symbol,
        image: wizardResult.image,
        ...(wizardResult.description && { description: wizardResult.description }),
      },
      socials: {
        ...(wizardResult.website && { website: wizardResult.website }),
        ...(wizardResult.twitter && { twitter: wizardResult.twitter }),
        ...(wizardResult.telegram && { telegram: wizardResult.telegram }),
      },
      quoteMint: wizardResult.quoteMint,
      depositStartTime: wizardResult.depositStartTime,
      tokenAllocation: wizardResult.tokenAllocation,
      raiseGoal: wizardResult.raiseGoal,
      raydiumLiquidityBps: wizardResult.raydiumLiquidityBps,
      fundsRecipient: wizardResult.fundsRecipient,
      creatorFeeWallet: wizardResult.creatorFeeWallet,
      firstBuyAmount: wizardResult.firstBuyAmount,
    },
  )

  const spinner = ora('Creating and registering launch via Genesis API...').start()

  try {
    const apiConfig: GenesisApiConfig = {
      baseUrl: ctx.apiUrl,
    }

    const allowedCommitments = ['processed', 'confirmed', 'finalized'] as const
    const commitment = allowedCommitments.includes(ctx.commitment as typeof allowedCommitments[number])
      ? (ctx.commitment as typeof allowedCommitments[number])
      : 'confirmed'

    const result = await createAndRegisterLaunch(
      ctx.umi,
      apiConfig,
      launchInput,
      { commitment },
    )

    spinner.succeed('Token launch created and registered successfully!')

    logger.log('')
    logger.logSuccess(`Genesis Account: ${result.genesisAccount}`)
    logger.log(`Mint Address: ${result.mintAddress}`)
    logger.log(`Launch ID: ${result.launch.id}`)
    logger.log(`Launch Link: ${result.launch.link}`)
    logger.log(`Token ID: ${result.token.id}`)
    logger.log('')
    logger.log('Transactions:')
    for (const sig of result.signatures) {
      const sigStr = txSignatureToString(sig)
      logger.log(`  ${sigStr}`)
      logger.log(
        `  ${generateExplorerUrl(
          ctx.explorer,
          ctx.chain,
          sigStr,
          'transaction',
        )}`,
      )
    }

    logger.log('')
    logger.log('Your token launch is live! Share the launch link with your community.')

    return {
      genesisAccount: result.genesisAccount,
      mintAddress: result.mintAddress,
      launchId: result.launch.id,
      launchLink: result.launch.link,
      signatures: result.signatures.map((sig: Uint8Array) => txSignatureToString(sig)),
    }
  } catch (error) {
    spinner.fail('Failed to create token launch')
    if (error && typeof error === 'object' && 'responseBody' in error) {
      logger.logJson((error as { responseBody: unknown }).responseBody)
    }
    throw error
  }
}

/* ------------------------------------------------------------------ */
/*  Sale bucket routing                                                */
/* ------------------------------------------------------------------ */

export interface WizardSaleBucket {
  kind: 'launch-pool' | 'presale'
  label: string
  bucketPda: string
  threshold?: string
}

/**
 * Why the user may not leave the bucket loop yet, or undefined if they may.
 * Every sale bucket must route its proceeds to an unlocked bucket before the
 * launch can finalize, so at least one unlocked bucket is required.
 */
export function bucketLoopExitBlocker(saleBucketCount: number, unlockedBucketCount: number): string | undefined {
  if (saleBucketCount === 0 || unlockedBucketCount > 0) return undefined
  return 'Add an unlocked bucket before finishing: every launch pool and presale must send its raised quote tokens ' +
    'to an unlocked bucket, or the Genesis program refuses to finalize the launch.'
}

const LAUNCH_POOL_SETTINGS = [
  { extension: 'minimumDepositAmount', label: 'minimum deposit', param: 'minimumDeposit' },
  { extension: 'depositLimit', label: 'deposit limit', param: 'depositLimit' },
  { extension: 'minimumQuoteTokenThreshold', label: 'minimum quote token threshold', param: 'minimumQuoteTokenThreshold' },
  { extension: 'softCap', label: 'soft cap', param: 'softCap' },
] as const

type LaunchPoolSettings = Partial<Record<(typeof LAUNCH_POOL_SETTINGS)[number]['param'], string>>

/**
 * Lists the requested optional settings that a launch pool does not have
 * on-chain, after its extensions transaction failed. If the bucket cannot be
 * read, every requested setting is listed.
 */
export async function missingLaunchPoolSettings(
  umi: Pick<Umi, 'rpc'>,
  bucket: PublicKey,
  requested: LaunchPoolSettings,
): Promise<string[]> {
  const wanted = LAUNCH_POOL_SETTINGS.filter(({ param }) => requested[param])
  const account = await safeFetchLaunchPoolBucketV2(umi, bucket).catch(() => null)
  return wanted
    .filter(({ extension }) => !account || account.extensions[extension].__option === 'None')
    .map(({ label }) => label)
}

interface SpinnerLike {
  fail: (text?: string) => unknown
  start: (text?: string) => unknown
  succeed: (text?: string) => unknown
}

export interface RouteSaleBucketsDeps {
  prompt: (label: string, destinations: RoutingDestination[], hasThreshold: boolean) =>
    Promise<{ quoteDestination: string; failureDestination?: string }>
  setBehaviors: (kind: WizardSaleBucket['kind'], bucket: string, behaviors: SaleBucketBehavior[]) => Promise<string>
  spinner: () => SpinnerLike
}

/**
 * Wizard step: asks where each sale bucket's proceeds (and, with a threshold,
 * its base tokens on failure) go, and sets the behaviors. Returns true when
 * every sale bucket was routed. On failure it prints the set-behaviors command
 * that fixes the bucket.
 */
export async function routeSaleBuckets(
  genesisAccount: string,
  saleBuckets: WizardSaleBucket[],
  unlockedBuckets: RoutingDestination[],
  logger: Pick<WizardLogger, 'log' | 'warn'>,
  deps: RouteSaleBucketsDeps,
  retryFlags: string[] = [],
): Promise<boolean> {
  if (saleBuckets.length === 0) return true

  const manualFix = (sale: WizardSaleBucket) => [
    `mplx genesis bucket set-behaviors ${genesisAccount} --bucket ${sale.bucketPda} --endBehavior <UNLOCKED_BUCKET>:${FULL_BPS}`,
    ...(sale.threshold ? [`--failureReallocation <UNLOCKED_BUCKET>:${FULL_BPS}`] : []),
    ...retryFlags,
  ].join(' ')

  if (unlockedBuckets.length === 0) {
    logger.warn(
      'Every launch pool and presale bucket must send its raised quote tokens to an unlocked bucket before the launch can be finalized, ' +
      'and no unlocked bucket was added to receive them.',
    )
    for (const sale of saleBuckets) {
      logger.log(`  Fix ${sale.label}: ${['mplx genesis bucket add-unlocked', genesisAccount, '...', ...retryFlags].join(' ')}, then ${manualFix(sale)}`)
    }

    return false
  }

  let complete = true
  for (const sale of saleBuckets) {
    const spinner = deps.spinner()
    let behaviors: SaleBucketBehavior[] | undefined
    try {
      const routing = await deps.prompt(sale.label, unlockedBuckets, Boolean(sale.threshold))
      const quoteRouting = parseEndBehaviors([`${routing.quoteDestination}:${FULL_BPS}`])
      validateQuoteRouting(quoteRouting)
      const failureReallocations = parseFailureReallocations(
        routing.failureDestination ? [`${routing.failureDestination}:${FULL_BPS}`] : [],
      )
      validateFailureReallocation(sale.threshold, failureReallocations)
      behaviors = [...quoteRouting, ...failureReallocations]

      spinner.start(`Setting end behaviors for ${sale.label}...`)
      const signature = await deps.setBehaviors(sale.kind, sale.bucketPda, behaviors)
      spinner.succeed(`End behaviors set for ${sale.label} (${signature})`)
    } catch (error) {
      complete = false
      spinner.fail(`Failed to set end behaviors for ${sale.label}`)
      logger.warn(`Error: ${error instanceof Error ? error.message : String(error)}`)
      logger.log(behaviors
        ? `  Retry with: ${setBehaviorsCommand(genesisAccount, sale.bucketPda, behaviors, retryFlags)}`
        : `  Fix with: ${manualFix(sale)}`)
    }
  }

  return complete
}

/* ------------------------------------------------------------------ */
/*  Manual Wizard                                                      */
/* ------------------------------------------------------------------ */

export async function runManualWizard(
  ctx: WizardContext,
  logger: WizardLogger,
): Promise<ManualWizardResult> {
  // Follow-up commands must target the same cluster and signer as this run.
  const nextCommand = (...parts: string[]) => [...parts, ...(ctx.retryFlags ?? [])].join(' ')

  // Step 1: Create the genesis account
  logger.log('')
  logger.log('--- Step 1: Create Genesis Account ---')
  const createResult = await promptGenesisCreate()

  const spinner = ora('Creating Genesis account...').start()
  let genesisAccountPda: string
  let baseMintPubkey: string
  let quoteMintPubkey: string

  try {
    const result = await createGenesisAccount(
      ctx.umi,
      ctx.identity,
      ctx.payer,
      createResult,
    )

    genesisAccountPda = String(result.genesisAccountPda)
    baseMintPubkey = String(result.baseMintPubkey)
    quoteMintPubkey = String(result.quoteMintPubkey)

    spinner.succeed('Genesis account created!')
    logger.log(`  Genesis Account: ${genesisAccountPda}`)
    logger.log(`  Base Mint: ${baseMintPubkey}`)
    logger.log(`  Signature: ${result.signature}`)
    logger.log('')
  } catch (error) {
    spinner.fail('Failed to create Genesis account')
    throw error
  }

  // Step 2: Add buckets in a loop
  logger.log('--- Step 2: Add Buckets ---')
  const bucketCounts = { launchPool: 0, presale: 0, unlocked: 0 }
  let totalBuckets = 0
  const bucketSummary: string[] = []
  // Sale buckets need their proceeds routed (and, with a threshold, a failure
  // reallocation) before the program will finalize; unlocked buckets are the
  // destinations offered for that.
  const saleBuckets: WizardSaleBucket[] = []
  const unlockedBuckets: RoutingDestination[] = []
  let settingsMissing = false

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const choice = await promptBucketChoice()

    if (choice === 'done') {
      const blocker = bucketLoopExitBlocker(saleBuckets.length, unlockedBuckets.length)
      if (!blocker) break
      logger.warn(blocker)
      logger.log('')
      continue
    }

    const bucketSpinner = ora()

    try {
      if (choice === 'launch-pool') {
        const params = await promptLaunchPoolBucket(bucketCounts.launchPool)
        bucketSpinner.start('Adding launch pool bucket...')
        const result = await addLaunchPoolBucket(
          ctx.umi,
          ctx.identity,
          ctx.payer,
          publicKey(genesisAccountPda),
          publicKey(baseMintPubkey),
          publicKey(quoteMintPubkey),
          params,
        )
        // The bucket exists even when its extensions failed, so it is always
        // tracked: it still has to be routed before the launch can finalize.
        if (result.extensionsError) {
          const { extensionsError } = result
          bucketSpinner.warn(`Launch pool bucket added, but setting its optional settings failed: ${result.bucketPda}`)
          logger.warn(`Error: ${extensionsError instanceof Error ? extensionsError.message : String(extensionsError)}`)
          const missing = await missingLaunchPoolSettings(ctx.umi, result.bucketPda, params)
          if (missing.length > 0) {
            settingsMissing = true
            logger.warn(
              `Launch Pool #${params.bucketIndex} was created without: ${missing.join(', ')}. ` +
              'The CLI cannot add these to an existing bucket.',
            )
          }
        } else {
          bucketSpinner.succeed(`Launch pool bucket added: ${result.bucketPda}`)
        }

        bucketCounts.launchPool++
        totalBuckets++
        bucketSummary.push(`  Launch Pool #${params.bucketIndex}: ${result.bucketPda}`)
        saleBuckets.push({
          kind: 'launch-pool',
          label: `Launch Pool #${params.bucketIndex}`,
          bucketPda: String(result.bucketPda),
          // Kept even if the extensions failed: a timed-out transaction can still
          // land, and a failure reallocation without a threshold never triggers.
          threshold: params.minimumQuoteTokenThreshold,
        })
      } else if (choice === 'presale') {
        const params = await promptPresaleBucket(bucketCounts.presale)
        bucketSpinner.start('Adding presale bucket...')
        const result = await addPresaleBucket(
          ctx.umi,
          ctx.identity,
          ctx.payer,
          publicKey(genesisAccountPda),
          publicKey(baseMintPubkey),
          publicKey(quoteMintPubkey),
          params,
        )
        bucketSpinner.succeed(`Presale bucket added: ${result.bucketPda}`)
        bucketCounts.presale++
        totalBuckets++
        bucketSummary.push(`  Presale #${params.bucketIndex}: ${result.bucketPda}`)
        saleBuckets.push({ kind: 'presale', label: `Presale #${params.bucketIndex}`, bucketPda: String(result.bucketPda) })
      } else if (choice === 'unlocked') {
        const params = await promptUnlockedBucket(bucketCounts.unlocked)
        bucketSpinner.start('Adding unlocked bucket...')
        const result = await addUnlockedBucket(
          ctx.umi,
          ctx.identity,
          ctx.payer,
          publicKey(genesisAccountPda),
          publicKey(baseMintPubkey),
          publicKey(quoteMintPubkey),
          params,
        )
        bucketSpinner.succeed(`Unlocked bucket added: ${result.bucketPda}`)
        bucketCounts.unlocked++
        totalBuckets++
        bucketSummary.push(`  Unlocked #${params.bucketIndex}: ${result.bucketPda}`)
        unlockedBuckets.push({ label: `Unlocked #${params.bucketIndex}`, address: String(result.bucketPda) })
      }
    } catch (error) {
      bucketSpinner.fail(`Failed to add ${choice} bucket`)
      logger.warn(`Error: ${error instanceof Error ? error.message : String(error)}`)
      logger.log('You can try adding another bucket or select "Done".')
    }

    logger.log('')
  }

  // Step 3: Route sale proceeds. The program refuses to finalize a sale bucket
  // whose quote routing does not total 10000 bps (277), or a threshold bucket
  // without a complete failure reallocation (278/280).
  let routingComplete = true
  if (saleBuckets.length > 0) {
    logger.log('')
    logger.log('--- Step 3: Route Sale Proceeds ---')
    routingComplete = await routeSaleBuckets(genesisAccountPda, saleBuckets, unlockedBuckets, logger, {
      prompt: promptSaleBucketRouting,
      setBehaviors: (kind, bucket, behaviors) => setSaleBucketBehaviors(
        ctx.umi,
        ctx.identity,
        ctx.payer,
        publicKey(genesisAccountPda),
        kind,
        publicKey(bucket),
        behaviors,
      ),
      spinner: () => ora(),
    }, ctx.retryFlags)
  }

  // Step 4: Optional finalize
  logger.log('')
  logger.log('--- Step 4: Finalize ---')
  let finalizeSignature: string | undefined

  if (totalBuckets > 0 && !routingComplete) {
    logger.log('Skipping finalize: not every sale bucket has its proceeds routed, so the program would refuse it.')
    logger.log('Fix each bucket with the set-behaviors command shown above, then run: ' +
      nextCommand('mplx genesis finalize', genesisAccountPda))
  } else if (totalBuckets > 0) {
    if (settingsMissing) {
      logger.warn('A launch pool is missing settings you asked for (see above). Finalizing locks the launch without them.')
    }

    const shouldFinalize = await confirm({ message: 'Finalize the Genesis account now?', default: !settingsMissing })
    if (shouldFinalize) {
      const finalizeSpinner = ora('Finalizing Genesis account...').start()
      try {
        // Fetch the genesis account to get the bucket count
        const genesisAccount = await safeFetchGenesisAccountV2(ctx.umi, publicKey(genesisAccountPda))
        if (!genesisAccount) {
          throw new Error('Genesis account not found')
        }

        finalizeSignature = await finalizeGenesis(
          ctx.umi,
          ctx.identity,
          publicKey(genesisAccountPda),
          publicKey(baseMintPubkey),
          genesisAccount.bucketCount,
        )
        finalizeSpinner.succeed('Genesis account finalized!')
      } catch (error) {
        finalizeSpinner.fail('Failed to finalize Genesis account')
        const hint = finalizeErrorHint(error, ctx.retryFlags)
        if (hint) logger.warn(hint)
        logger.warn(`Error: ${error instanceof Error ? error.message : String(error)}`)
        logger.log('You can finalize later with: ' + nextCommand('mplx genesis finalize', genesisAccountPda))
      }
    }
  } else {
    logger.log('No buckets added. Skipping finalize.')
    logger.log('Add buckets later with: ' + nextCommand('mplx genesis bucket add-launch-pool', genesisAccountPda, '...'))
  }

  // Step 5: Optional register on platform
  logger.log('')
  logger.log('--- Step 5: Register on Platform (Optional) ---')
  const shouldRegister = await confirm({
    message: 'Register this launch on the Metaplex platform?',
    default: false,
  })

  let registrationResult: { launchId: string; launchLink: string } | undefined
  if (shouldRegister) {
    const registerSpinner = ora('Registering on platform...')
    try {
      const registerData = await promptRegisterLaunch()

      const launchInput = buildLaunchInput(
        ctx.identity.publicKey.toString(),
        ctx.chain,
        {
          launchType: 'launchpool',
          token: {
            name: createResult.name,
            symbol: createResult.symbol,
            image: registerData.image,
            ...(registerData.description && { description: registerData.description }),
          },
          socials: {
            ...(registerData.website && { website: registerData.website }),
            ...(registerData.twitter && { twitter: registerData.twitter }),
            ...(registerData.telegram && { telegram: registerData.telegram }),
          },
          quoteMint: registerData.quoteMint,
          depositStartTime: registerData.depositStartTime,
          tokenAllocation: registerData.tokenAllocation,
          raiseGoal: registerData.raiseGoal,
          raydiumLiquidityBps: registerData.raydiumLiquidityBps,
          fundsRecipient: registerData.fundsRecipient,
        },
      )

      const apiConfig: GenesisApiConfig = {
        baseUrl: ctx.apiUrl,
      }

      registerSpinner.start()
      const result = await registerLaunch(ctx.umi, apiConfig, {
        genesisAccount: genesisAccountPda,
        createLaunchInput: launchInput,
      })

      registerSpinner.succeed('Registered on Metaplex platform!')
      logger.log(`  Launch ID: ${result.launch.id}`)
      logger.log(`  Launch Link: ${result.launch.link}`)

      registrationResult = {
        launchId: result.launch.id,
        launchLink: result.launch.link,
      }
    } catch (error) {
      registerSpinner.fail('Registration failed')
      logger.warn(`Registration failed: ${error instanceof Error ? error.message : String(error)}`)
      if (error && typeof error === 'object' && 'responseBody' in error) {
        logger.logJson((error as { responseBody: unknown }).responseBody)
      }
      logger.log('You can register later with: ' + nextCommand('mplx genesis launch register', genesisAccountPda, '...'))
    }
  }

  // Summary
  logger.log('')
  logger.log('============================================')
  logger.log('  Genesis Launch Summary')
  logger.log('============================================')
  logger.log('')
  logger.logSuccess(`Genesis Account: ${genesisAccountPda}`)
  logger.log(`Base Mint: ${baseMintPubkey}`)
  logger.log(`Quote Mint: ${quoteMintPubkey}`)
  logger.log(`Token: ${createResult.name} (${createResult.symbol})`)
  logger.log(`Total Supply: ${createResult.totalSupply}`)
  logger.log(`Decimals: ${createResult.decimals}`)
  logger.log(`Funding Mode: ${createResult.fundingMode}`)
  logger.log('')
  if (bucketSummary.length > 0) {
    logger.log('Buckets:')
    for (const line of bucketSummary) {
      logger.log(line)
    }
    logger.log('')
  }
  if (finalizeSignature) {
    logger.log(`Finalized: Yes (${finalizeSignature})`)
  } else {
    logger.log('Finalized: No')
  }

  return {
    genesisAccount: genesisAccountPda,
    baseMint: baseMintPubkey,
    quoteMint: quoteMintPubkey,
    name: createResult.name,
    symbol: createResult.symbol,
    totalSupply: createResult.totalSupply,
    decimals: createResult.decimals,
    fundingMode: createResult.fundingMode,
    buckets: totalBuckets,
    finalized: !!finalizeSignature,
    ...(registrationResult ? { registration: registrationResult } : {}),
  }
}
