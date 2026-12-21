import {
  addLaunchPoolBucketV2Base,
  addLaunchPoolBucketV2Extensions,
  AllowlistInitArgsArgs,
  ClaimScheduleArgs,
  createClaimSchedule,
  createTimeAbsoluteCondition,
  findLaunchPoolBucketV2Pda,
  LaunchPoolV2ExtensionArgs,
  LinearBpsScheduleV2Args,
  safeFetchGenesisAccountV2,
  setLaunchPoolBucketV2Behaviors,
} from '@metaplex-foundation/genesis'
import { publicKey } from '@metaplex-foundation/umi'
import { Args, Flags } from '@oclif/core'
import ora from 'ora'

import { TransactionCommand } from '../../../TransactionCommand.js'
import { generateExplorerUrl } from '../../../explorers.js'
import { txSignatureToString } from '../../../lib/util.js'
import { validateSoftCap } from '../../../lib/genesis/softCap.js'
import {
  checkBehaviorDestinations,
  parseEndBehaviors,
  parseFailureReallocations,
  SaleBucketBehavior,
  setBehaviorsCommand,
  validateFailureReallocation,
  validateQuoteRouting,
} from '../../../lib/genesis/behaviors.js'
import umiSendAndConfirmTransaction from '../../../lib/umi/sendAndConfirm.js'

export default class AddLaunchPool extends TransactionCommand<typeof AddLaunchPool> {
  static override description = `Add a launch pool bucket to a Genesis account.

Launch pools use a pro-rata allocation model where:
- Everyone gets the same price
- Allocation is based on contribution relative to total contributions
- No frontrunning or sniping possible

The bucket requires start/end conditions for deposits and claims.
Use Unix timestamps for absolute times.

--endBehavior is required: it routes the raised quote tokens to other buckets
(usually an unlocked bucket) and its percentages must total 10000 bps, or the
Genesis program refuses to finalize the launch.

Optional floor and ceiling:
- --minimumQuoteTokenThreshold sets a floor. If total deposits fall below it the
  launch fails and every depositor can take a full refund. It needs
  --failureReallocation (totalling 10000 bps) to say which bucket(s) receive
  the base tokens of a failed raise.
- --softCap sets a ceiling. Deposits above it are still accepted and the launch
  still succeeds, but the excess is refunded pro-rata and the bucket keeps at
  most the cap. Use "mplx genesis refund" to recover the excess.`

  static override examples = [
    '$ mplx genesis bucket add-launch-pool GenesisAddress... --allocation 500000000 --depositStart 1704067200 --depositEnd 1704153600 --claimStart 1704153600 --claimEnd 1704240000 --endBehavior "<UNLOCKED_BUCKET_ADDRESS>:10000"',
    '$ mplx genesis bucket add-launch-pool GenesisAddress... --allocation 1000000000 --depositStart 1704067200 --depositEnd 1704153600 --claimStart 1704153600 --claimEnd 1704240000 --endBehavior "<TREASURY_BUCKET>:8000" --endBehavior "<TEAM_BUCKET>:2000"',
    '$ mplx genesis bucket add-launch-pool GenesisAddress... --allocation 1000000000 --depositStart 1704067200 --depositEnd 1704153600 --claimStart 1704153600 --claimEnd 1704240000 --endBehavior "<UNLOCKED_BUCKET_ADDRESS>:10000" --minimumQuoteTokenThreshold 10000000000 --failureReallocation "<UNLOCKED_BUCKET_ADDRESS>:10000" --softCap 100000000000',
  ]

  static override usage = 'genesis bucket add-launch-pool [GENESIS] [FLAGS]'

  static override args = {
    genesis: Args.string({
      description: 'The Genesis account address',
      required: true,
    }),
  }

  static override flags = {
    allocation: Flags.string({
      char: 'a',
      description: 'Base token allocation for this bucket (in base units)',
      required: true,
    }),
    depositStart: Flags.string({
      description: 'Unix timestamp when deposits start',
      required: true,
    }),
    depositEnd: Flags.string({
      description: 'Unix timestamp when deposits end',
      required: true,
    }),
    claimStart: Flags.string({
      description: 'Unix timestamp when claims start',
      required: true,
    }),
    claimEnd: Flags.string({
      description: 'Unix timestamp when claims end',
      required: true,
    }),
    bucketIndex: Flags.integer({
      char: 'b',
      description: 'Bucket index (default: 0)',
      required: false,
    }),
    endBehavior: Flags.string({
      description: 'Where the raised quote tokens go, as <destinationBucketAddress>:<percentageBps> (can specify multiple; must total 10000)',
      multiple: true,
      required: true,
    }),
    failureReallocation: Flags.string({
      description: 'Where the base tokens go if the raise fails, as <destinationBucketAddress>:<percentageBps> (can specify multiple; must total 10000). Required with --minimumQuoteTokenThreshold',
      multiple: true,
      required: false,
    }),
    minimumDeposit: Flags.string({
      description: 'Minimum deposit amount per transaction (in base units)',
      required: false,
    }),
    depositLimit: Flags.string({
      description: 'Maximum deposit limit per user (in base units)',
      required: false,
    }),
    minimumQuoteTokenThreshold: Flags.string({
      description: 'Minimum total quote tokens required for the bucket to succeed (floor)',
      required: false,
    }),
    softCap: Flags.string({
      description: 'Maximum total quote tokens the bucket keeps (ceiling). Deposits above this are refunded pro-rata',
      required: false,
    }),
    depositPenalty: Flags.string({
      description: 'Deposit penalty schedule as JSON: {"slopeBps":0,"interceptBps":200,"maxBps":200,"startTime":0,"endTime":0}',
      required: false,
    }),
    withdrawPenalty: Flags.string({
      description: 'Withdraw penalty schedule as JSON: {"slopeBps":0,"interceptBps":200,"maxBps":200,"startTime":0,"endTime":0}',
      required: false,
    }),
    bonusSchedule: Flags.string({
      description: 'Bonus schedule as JSON: {"slopeBps":0,"interceptBps":0,"maxBps":0,"startTime":0,"endTime":0}',
      required: false,
    }),
    claimSchedule: Flags.string({
      description: 'Claim schedule as JSON: {"startTime":0,"endTime":0,"period":0,"cliffTime":0,"cliffAmountBps":0}',
      required: false,
    }),
    allowlist: Flags.string({
      description: 'Allowlist config as JSON: {"merkleTreeHeight":10,"merkleRoot":"<hex>","endTime":0,"quoteCap":0}',
      required: false,
    }),
  }

  public async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AddLaunchPool)
    const spinner = ora('Adding launch pool bucket...').start()

    try {
      const genesisAddress = publicKey(args.genesis)

      // Fetch the Genesis account
      spinner.text = 'Fetching Genesis account details...'
      const genesisAccount = await safeFetchGenesisAccountV2(this.context.umi, genesisAddress)

      if (!genesisAccount) {
        spinner.fail('Genesis account not found')
        this.error(`Genesis account not found at address: ${args.genesis}`)
      }

      if (genesisAccount.finalized) {
        spinner.fail('Genesis account is already finalized')
        this.error('Cannot add buckets to a finalized Genesis account')
      }

      const bucketIndex = flags.bucketIndex ?? 0

      // Parse timestamps
      const depositStart = BigInt(flags.depositStart)
      const depositEnd = BigInt(flags.depositEnd)
      const claimStart = BigInt(flags.claimStart)
      const claimEnd = BigInt(flags.claimEnd)

      if (depositEnd < depositStart) {
        throw new Error('"depositEnd" must be greater than or equal to "depositStart"')
      }
      if (claimEnd < claimStart) {
        throw new Error('"claimEnd" must be greater than or equal to "claimStart"')
      }

      // Parse allocation
      const allocation = BigInt(flags.allocation)

      // Validate the soft cap locally so users get a clear message instead of
      // InvalidSoftCap (221) / SoftCapBelowThreshold (222) from the program.
      validateSoftCap(flags.softCap, flags.minimumQuoteTokenThreshold)

      // Build conditions using SDK helper
      const depositStartCondition = createTimeAbsoluteCondition(depositStart)
      const depositEndCondition = createTimeAbsoluteCondition(depositEnd)
      const claimStartCondition = createTimeAbsoluteCondition(claimStart)
      const claimEndCondition = createTimeAbsoluteCondition(claimEnd)

      // Parse and check end behaviors before any transaction is sent: the
      // program refuses to finalize without complete quote routing (277) and,
      // with a threshold, complete failure reallocation (278/280).
      const quoteRouting = parseEndBehaviors(flags.endBehavior)
      validateQuoteRouting(quoteRouting)
      const failureReallocations = parseFailureReallocations(flags.failureReallocation)
      validateFailureReallocation(flags.minimumQuoteTokenThreshold, failureReallocations)
      const endBehaviors: SaleBucketBehavior[] = [...quoteRouting, ...failureReallocations]

      // Parse optional LinearBpsScheduleV2 fields (updated for V2 format)
      const parseLinearBpsSchedule = (json: string) => {
        const parsed = JSON.parse(json)
        const startTime = BigInt(parsed.startTime)
        const endTime = BigInt(parsed.endTime)
        if (endTime < startTime) {
          throw new Error('"endTime" must be greater than or equal to "startTime" in schedule')
        }
        return {
          duration: endTime - startTime,
          interceptBps: BigInt(parsed.interceptBps),
          maxBps: BigInt(parsed.maxBps),
          reserved: new Uint8Array(64),
          slopeBps: BigInt(parsed.slopeBps),
          startCondition: createTimeAbsoluteCondition(startTime),
        }
      }

      // Parse optional ClaimSchedule
      const parseClaimSchedule = (json: string) => {
        const parsed = JSON.parse(json)
        return createClaimSchedule({
          startTime: BigInt(parsed.startTime),
          endTime: BigInt(parsed.endTime),
          period: BigInt(parsed.period),
          cliffTime: BigInt(parsed.cliffTime),
          cliffAmountBps: Number(parsed.cliffAmountBps),
        })
      }

      // Parse optional Allowlist
      const parseAllowlist = (json: string) => {
        const parsed = JSON.parse(json)
        return {
          enabled: true,
          merkleTreeHeight: Number(parsed.merkleTreeHeight),
          padding: new Array(3).fill(0),
          merkleRoot: Uint8Array.from(Buffer.from(parsed.merkleRoot, 'hex')),
          endTime: BigInt(parsed.endTime),
          quoteCap: BigInt(parsed.quoteCap),
        }
      }

      // Compute bucket PDA once for reuse
      const [bucketPda] = findLaunchPoolBucketV2Pda(this.context.umi, {
        genesisAccount: genesisAddress,
        bucketIndex,
      })

      // Parse extensions before any on-chain write so invalid JSON fails fast
      const extensions = buildExtensions(flags, parseLinearBpsSchedule, parseClaimSchedule, parseAllowlist)

      // The program only checks destinations at finalize (269); check them now.
      spinner.text = 'Checking destination buckets...'
      const destinationWarnings = await checkBehaviorDestinations(this.context.umi, genesisAddress, endBehaviors)
      for (const warning of destinationWarnings) this.warn(warning)

      // Transaction 1: Create the bucket with base fields only (fits in tx size limit)
      spinner.text = 'Creating launch pool bucket...'
      const baseTx = addLaunchPoolBucketV2Base(this.context.umi, {
        genesisAccount: genesisAddress,
        baseMint: genesisAccount.baseMint,
        quoteMint: genesisAccount.quoteMint,
        authority: this.context.umi.identity,
        payer: this.context.payer,
        bucketIndex,
        baseTokenAllocation: allocation,
        depositStartCondition,
        depositEndCondition,
        claimStartCondition,
        claimEndCondition,
      })

      const result = await umiSendAndConfirmTransaction(this.context.umi, baseTx)

      // Transaction 2: Add extensions if any optional fields were provided

      let extensionsSignature: string | undefined
      let extensionsError: unknown
      if (extensions.length > 0) {
        try {
          spinner.text = 'Setting extensions...'
          const extensionsTx = addLaunchPoolBucketV2Extensions(this.context.umi, {
            authority: this.context.umi.identity,
            bucket: bucketPda,
            extensions,
            genesisAccount: genesisAddress,
            padding: Array.from({ length: 3 }, () => 0),
            payer: this.context.payer,
          })
          const extensionsResult = await umiSendAndConfirmTransaction(this.context.umi, extensionsTx)
          extensionsSignature = txSignatureToString(extensionsResult.transaction.signature as Uint8Array)
        } catch (error) {
          extensionsError = error
        }
      }

      // Transaction 3: Set end behaviors in a separate transaction if provided
      let behaviorsSignature: string | undefined
      let behaviorsError: unknown
      if (endBehaviors.length > 0) {
        try {
          spinner.text = 'Setting end behaviors...'
          const setBehaviorsTx = setLaunchPoolBucketV2Behaviors(this.context.umi, {
            genesisAccount: genesisAddress,
            bucket: bucketPda,
            authority: this.context.umi.identity,
            payer: this.context.payer,
            padding: new Array(3).fill(0),
            endBehaviors,
          })

          const behaviorsResult = await umiSendAndConfirmTransaction(this.context.umi, setBehaviorsTx)
          behaviorsSignature = txSignatureToString(behaviorsResult.transaction.signature as Uint8Array)
        } catch (error) {
          behaviorsError = error
        }
      }

      if (extensionsError) {
        spinner.warn('Bucket created but failed to set extensions')
        this.warn(
          `Extensions were not set for bucket ${bucketPda}.\n` +
          `Error: ${extensionsError instanceof Error ? extensionsError.message : String(extensionsError)}`
        )
      }

      if (behaviorsError) {
        spinner.warn('Bucket created but failed to set end behaviors')
        this.warn(
          `End behaviors were not set for bucket ${bucketPda}, so the launch cannot be finalized yet.\n` +
          `Error: ${behaviorsError instanceof Error ? behaviorsError.message : String(behaviorsError)}\n` +
          `Retry with:\n  ${setBehaviorsCommand(String(genesisAddress), String(bucketPda), endBehaviors)}`
        )
      }

      if (!extensionsError && !behaviorsError) {
        spinner.succeed('Launch pool bucket added successfully!')
      }

      this.log('')
      if (!extensionsError && !behaviorsError) {
        this.logSuccess(`Launch Pool Bucket Added`)
      } else {
        this.log('Launch Pool Bucket Added (with warnings)')
      }
      this.log('')
      this.log('Bucket Details:')
      this.log(`  Genesis Account: ${genesisAddress}`)
      this.log(`  Bucket Address: ${bucketPda}`)
      this.log(`  Bucket Index: ${bucketIndex}`)
      this.log(`  Token Allocation: ${flags.allocation}`)
      if (flags.minimumQuoteTokenThreshold) {
        this.log(`  Minimum Quote Token Threshold: ${flags.minimumQuoteTokenThreshold}`)
      }
      if (flags.softCap) {
        this.log(`  Soft Cap: ${flags.softCap}`)
      }
      this.log('')
      this.log('Schedule:')
      this.log(`  Deposit Start: ${new Date(Number(depositStart) * 1000).toISOString()}`)
      this.log(`  Deposit End: ${new Date(Number(depositEnd) * 1000).toISOString()}`)
      this.log(`  Claim Start: ${new Date(Number(claimStart) * 1000).toISOString()}`)
      this.log(`  Claim End: ${new Date(Number(claimEnd) * 1000).toISOString()}`)
      this.log('')
      this.log(`Transaction: ${txSignatureToString(result.transaction.signature as Uint8Array)}`)
      this.log('')
      this.log(
        generateExplorerUrl(
          this.context.explorer,
          this.context.chain,
          txSignatureToString(result.transaction.signature as Uint8Array),
          'transaction'
        )
      )

      if (extensionsSignature) {
        this.log('')
        this.log(`Extensions Transaction: ${extensionsSignature}`)
        this.log(
          generateExplorerUrl(
            this.context.explorer,
            this.context.chain,
            extensionsSignature,
            'transaction'
          )
        )
      }

      if (behaviorsSignature) {
        this.log('')
        this.log(`Behaviors Transaction: ${behaviorsSignature}`)
        this.log(
          generateExplorerUrl(
            this.context.explorer,
            this.context.chain,
            behaviorsSignature,
            'transaction'
          )
        )
      }

      if (extensionsError || behaviorsError) {
        process.exitCode = 1
        return
      }

      return {
        genesisAccount: genesisAddress.toString(),
        bucket: bucketPda.toString(),
        bucketIndex,
        signature: txSignatureToString(result.transaction.signature as Uint8Array),
        explorer: generateExplorerUrl(this.context.explorer, this.context.chain, txSignatureToString(result.transaction.signature as Uint8Array), 'transaction'),
      }

    } catch (error) {
      spinner.fail('Failed to add launch pool bucket')
      throw error
    }
  }
}

function buildExtensions(
  flags: {
    allowlist?: string
    bonusSchedule?: string
    claimSchedule?: string
    depositLimit?: string
    depositPenalty?: string
    minimumDeposit?: string
    minimumQuoteTokenThreshold?: string
    softCap?: string
    withdrawPenalty?: string
  },
  parseLinearBpsSchedule: (json: string) => LinearBpsScheduleV2Args,
  parseClaimSchedule: (json: string) => ClaimScheduleArgs,
  parseAllowlist: (json: string) => AllowlistInitArgsArgs,
): LaunchPoolV2ExtensionArgs[] {
  const extensions: LaunchPoolV2ExtensionArgs[] = []

  if (flags.depositPenalty) {
    extensions.push({ __kind: 'DepositPenalty', depositPenalty: parseLinearBpsSchedule(flags.depositPenalty) })
  }

  if (flags.withdrawPenalty) {
    extensions.push({ __kind: 'WithdrawPenalty', withdrawPenalty: parseLinearBpsSchedule(flags.withdrawPenalty) })
  }

  if (flags.bonusSchedule) {
    extensions.push({ __kind: 'BonusSchedule', bonusSchedule: parseLinearBpsSchedule(flags.bonusSchedule) })
  }

  if (flags.depositLimit) {
    extensions.push({ __kind: 'DepositLimit', depositLimit: { limit: BigInt(flags.depositLimit) } })
  }

  if (flags.allowlist) {
    extensions.push({ __kind: 'Allowlist', allowlist: parseAllowlist(flags.allowlist) })
  }

  if (flags.claimSchedule) {
    extensions.push({ __kind: 'ClaimSchedule', claimSchedule: parseClaimSchedule(flags.claimSchedule) })
  }

  if (flags.minimumDeposit) {
    extensions.push({ __kind: 'MinimumDepositAmount', minimumDepositAmount: { amount: BigInt(flags.minimumDeposit) } })
  }

  if (flags.minimumQuoteTokenThreshold) {
    extensions.push({ __kind: 'MinimumQuoteTokenThreshold', minimumQuoteTokenThreshold: { amount: BigInt(flags.minimumQuoteTokenThreshold) } })
  }

  if (flags.softCap) {
    extensions.push({ __kind: 'SoftCap', softCap: { amount: BigInt(flags.softCap) } })
  }

  return extensions
}
