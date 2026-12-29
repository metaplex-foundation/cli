import {
  GENESIS_PROGRAM_ID,
  Key,
  deserializeLaunchPoolBucketV2,
  deserializePresaleBucketV2,
  safeFetchGenesisAccountV2,
} from '@metaplex-foundation/genesis'
import { isSome, publicKey } from '@metaplex-foundation/umi'
import { Args, Flags } from '@oclif/core'
import ora from 'ora'

import { TransactionCommand } from '../../../TransactionCommand.js'
import { generateExplorerUrl } from '../../../explorers.js'
import {
  SaleBucketBehavior,
  checkBehaviorDestinations,
  parseEndBehaviors,
  parseFailureReallocations,
  retryContextFlags,
  validateFailureReallocation,
  validateQuoteRouting,
} from '../../../lib/genesis/behaviors.js'
import { setSaleBucketBehaviors } from '../../../lib/genesis/operations.js'

export default class SetBehaviors extends TransactionCommand<typeof SetBehaviors> {
  static override args = {
    genesis: Args.string({
      description: 'The Genesis account address',
      required: true,
    }),
  }

  static override description = `Set the end behaviors of an existing launch pool or presale bucket.

Use this to fix a bucket before finalize: for example when add-launch-pool or
add-presale created the bucket but failed to set its behaviors, or when the
behaviors point at the wrong bucket. It replaces all behaviors already set.

The same rules as add-launch-pool apply:
- --endBehavior is required and its percentages must total 10000 bps.
- If the bucket has a minimum quote token threshold, --failureReallocation is
  required and must total 10000 bps.
- Destinations must be buckets of this Genesis account: an unlocked (or
  Raydium) bucket for --endBehavior, an unlocked bucket for --failureReallocation.

Behaviors cannot be changed after the Genesis account is finalized.`

  static override examples = [
    '$ mplx genesis bucket set-behaviors GenesisAddress... --bucket <LAUNCH_POOL_BUCKET> --endBehavior "<UNLOCKED_BUCKET_ADDRESS>:10000"',
    '$ mplx genesis bucket set-behaviors GenesisAddress... --bucket <LAUNCH_POOL_BUCKET> --endBehavior "<UNLOCKED_BUCKET_ADDRESS>:10000" --failureReallocation "<UNLOCKED_BUCKET_ADDRESS>:10000"',
  ]

  static override flags = {
    bucket: Flags.string({
      description: 'Address of the launch pool or presale bucket',
      required: true,
    }),
    endBehavior: Flags.string({
      description: 'Where the raised quote tokens go, as <destinationBucketAddress>:<percentageBps> (can specify multiple; must total 10000)',
      multiple: true,
      required: true,
    }),
    failureReallocation: Flags.string({
      description: 'Where the base tokens go if the raise fails, as <destinationBucketAddress>:<percentageBps> (can specify multiple; must total 10000). Required when the bucket has a minimum quote token threshold',
      multiple: true,
      required: false,
    }),
  }

  static override usage = 'genesis bucket set-behaviors [GENESIS] [FLAGS]'

  public async run() {
    const { args, flags } = await this.parse(SetBehaviors)
    const spinner = ora('Fetching Genesis account...').start()

    try {
      const genesisAddress = publicKey(args.genesis)
      const bucketAddress = publicKey(flags.bucket)

      const genesisAccount = await safeFetchGenesisAccountV2(this.context.umi, genesisAddress)
      if (!genesisAccount) {
        spinner.fail('Genesis account not found')
        this.error(`Genesis account not found at address: ${args.genesis}`)
      }

      if (genesisAccount.finalized) {
        spinner.fail('Genesis account is already finalized')
        this.error('Behaviors cannot be changed on a finalized Genesis account')
      }

      spinner.text = 'Fetching bucket...'
      const account = await this.context.umi.rpc.getAccount(bucketAddress)
      if (!account.exists || String(account.owner) !== String(GENESIS_PROGRAM_ID)) {
        spinner.fail('Bucket not found')
        this.error(`No Genesis bucket found at address: ${flags.bucket}`)
      }

      let kind: 'launch-pool' | 'presale'
      let bucketGenesis: string
      let hasThreshold: boolean
      switch (account.data[0]) {
        case Key.LaunchPoolBucketV2: {
          const bucket = deserializeLaunchPoolBucketV2(account)
          kind = 'launch-pool'
          bucketGenesis = String(bucket.bucket.genesis)
          hasThreshold = isSome(bucket.extensions.minimumQuoteTokenThreshold)
          break
        }

        case Key.PresaleBucketV2: {
          const bucket = deserializePresaleBucketV2(account)
          kind = 'presale'
          bucketGenesis = String(bucket.bucket.genesis)
          hasThreshold = isSome(bucket.extensions.minimumQuoteTokenThreshold)
          break
        }

        default: {
          spinner.fail('Not a sale bucket')
          this.error(`${flags.bucket} is not a launch pool or presale bucket`)
        }
      }

      if (bucketGenesis !== String(genesisAddress)) {
        spinner.fail('Bucket belongs to another Genesis account')
        this.error(`Bucket ${flags.bucket} belongs to Genesis account ${bucketGenesis}, not ${args.genesis}`)
      }

      // Same checks as add-launch-pool / add-presale, before any transaction.
      const quoteRouting = parseEndBehaviors(flags.endBehavior)
      validateQuoteRouting(quoteRouting)
      const failureReallocations = parseFailureReallocations(flags.failureReallocation)
      validateFailureReallocation(hasThreshold ? 'set' : undefined, failureReallocations)
      const endBehaviors: SaleBucketBehavior[] = [...quoteRouting, ...failureReallocations]

      spinner.text = 'Checking destination buckets...'
      const destinationWarnings = await checkBehaviorDestinations(
        this.context.umi,
        genesisAddress,
        endBehaviors,
        retryContextFlags(this.flags),
      )
      for (const warning of destinationWarnings) this.warn(warning)

      spinner.text = 'Setting end behaviors...'
      const signature = await setSaleBucketBehaviors(
        this.context.umi,
        this.context.umi.identity,
        this.context.payer,
        genesisAddress,
        kind,
        bucketAddress,
        endBehaviors,
      )
      spinner.succeed('End behaviors set')

      const explorer = generateExplorerUrl(this.context.explorer, this.context.chain, signature, 'transaction')
      this.log('')
      this.logSuccess('End Behaviors Set')
      this.log('')
      this.log(`  Genesis Account: ${genesisAddress}`)
      this.log(`  Bucket Address: ${bucketAddress}`)
      this.log(`  Bucket Type: ${kind === 'launch-pool' ? 'Launch Pool' : 'Presale'}`)
      for (const b of endBehaviors) {
        this.log(`  ${b.__kind}: ${b.destinationBucket} ${b.percentageBps} bps`)
      }

      this.log('')
      this.log(`Transaction: ${signature}`)
      this.log('')
      this.log(explorer)

      return {
        bucket: bucketAddress.toString(),
        explorer,
        genesisAccount: genesisAddress.toString(),
        signature,
      }
    } catch (error) {
      if (spinner.isSpinning) spinner.fail('Failed to set end behaviors')
      throw error
    }
  }
}
