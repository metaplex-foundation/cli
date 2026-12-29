import {
  GENESIS_PROGRAM_ID,
  Key,
  deserializeRaydiumClmmBucketV2,
  deserializeRaydiumCpmmBucketV2,
  deserializeUnlockedBucketV2,
} from '@metaplex-foundation/genesis'
import { Context, PublicKey, RpcAccount, publicKey } from '@metaplex-foundation/umi'

/**
 * End behaviors for sale buckets (launch pool, presale).
 *
 * The deployed Genesis program (genesis#497, live since release/genesis@0.42.1)
 * refuses `finalizeV2` unless:
 * - every sale bucket's `SendQuoteTokenPercentage` behaviors total exactly
 *   10000 bps (`IncompleteQuoteRouting`, 277), and
 * - a bucket with a minimum quote token threshold carries
 *   `ReallocateBaseTokensOnFailure` behaviors totalling exactly 10000 bps
 *   (`MissingFailureReallocationBehavior` 278, `IncompleteFailureReallocation` 280).
 *
 * Behaviors cannot be changed after finalize, so these are checked before any
 * transaction is sent.
 */

export const FULL_BPS = 10_000

export type SendQuoteTokenPercentageBehavior = {
  __kind: 'SendQuoteTokenPercentage'
  destinationBucket: ReturnType<typeof publicKey>
  padding: number[]
  percentageBps: number
  processed: boolean
}

export type ReallocateBaseTokensOnFailureBehavior = {
  __kind: 'ReallocateBaseTokensOnFailure'
  destinationBucket: ReturnType<typeof publicKey>
  padding: number[]
  percentageBps: number
  processed: boolean
}

export type SaleBucketBehavior = ReallocateBaseTokensOnFailureBehavior | SendQuoteTokenPercentageBehavior

function parseDestinationAndBps(value: string, flagName: string): { destination: string; percentageBps: number } {
  const [destination, percentageBpsStr, ...rest] = value.split(':')
  if (!destination || !percentageBpsStr || rest.length > 0) {
    throw new Error(`Invalid ${flagName} format: "${value}". Expected format: <destinationBucketAddress>:<percentageBps>`)
  }

  const percentageBps = Number(percentageBpsStr)
  if (!Number.isInteger(percentageBps) || percentageBps <= 0 || percentageBps > FULL_BPS) {
    throw new Error(
      `Invalid percentageBps "${percentageBpsStr}" in "${value}". Expected an integer between 1 and ${FULL_BPS}`,
    )
  }

  try {
    publicKey(destination)
  } catch {
    throw new Error(`Invalid destination bucket address "${destination}" in ${flagName} "${value}"`)
  }

  return { destination, percentageBps }
}

/** Parses `--endBehavior <bucket>:<bps>` values into `SendQuoteTokenPercentage` behaviors. */
export function parseEndBehaviors(values: string[] | undefined): SendQuoteTokenPercentageBehavior[] {
  return (values ?? []).map((value) => {
    const { destination, percentageBps } = parseDestinationAndBps(value, 'end behavior')
    return {
      __kind: 'SendQuoteTokenPercentage' as const,
      destinationBucket: publicKey(destination),
      padding: Array.from({length: 4}, () => 0),
      percentageBps,
      processed: false,
    }
  })
}

/** Parses `--failureReallocation <bucket>:<bps>` values into `ReallocateBaseTokensOnFailure` behaviors. */
export function parseFailureReallocations(values: string[] | undefined): ReallocateBaseTokensOnFailureBehavior[] {
  return (values ?? []).map((value) => {
    const { destination, percentageBps } = parseDestinationAndBps(value, 'failure reallocation')
    return {
      __kind: 'ReallocateBaseTokensOnFailure' as const,
      destinationBucket: publicKey(destination),
      padding: Array.from({length: 4}, () => 0),
      percentageBps,
      processed: false,
    }
  })
}

function totalBps(behaviors: { percentageBps: number }[]): number {
  return behaviors.reduce((sum, b) => sum + b.percentageBps, 0)
}

/** Throws unless the quote routing covers exactly 100% of the bucket's proceeds. */
export function validateQuoteRouting(endBehaviors: SendQuoteTokenPercentageBehavior[]): void {
  if (endBehaviors.length === 0) {
    throw new Error(
      `A sale bucket needs at least one --endBehavior <destinationBucketAddress>:<percentageBps>, totalling ${FULL_BPS}. ` +
      'Without it the Genesis program refuses to finalize the launch (IncompleteQuoteRouting, 277).',
    )
  }

  const total = totalBps(endBehaviors)
  if (total !== FULL_BPS) {
    throw new Error(
      `--endBehavior percentages must total exactly ${FULL_BPS} bps (got ${total}). ` +
      'Otherwise the Genesis program refuses to finalize the launch (IncompleteQuoteRouting, 277).',
    )
  }
}

/**
 * Throws unless a bucket with a minimum quote token threshold reallocates
 * exactly 100% of its base tokens on failure. Failure reallocations without a
 * threshold are allowed: the program accepts them, and they never trigger.
 */
export function validateFailureReallocation(
  minimumQuoteTokenThreshold: string | undefined,
  failureReallocations: ReallocateBaseTokensOnFailureBehavior[],
): void {
  if (!minimumQuoteTokenThreshold) return

  if (failureReallocations.length === 0) {
    throw new Error(
      '--minimumQuoteTokenThreshold needs at least one --failureReallocation <destinationBucketAddress>:<percentageBps>, ' +
      `totalling ${FULL_BPS}, so a failed raise can hand its base tokens to another bucket. ` +
      'Without it the Genesis program refuses to finalize the launch (MissingFailureReallocationBehavior, 278).',
    )
  }

  const total = totalBps(failureReallocations)
  if (total !== FULL_BPS) {
    throw new Error(
      `--failureReallocation percentages must total exactly ${FULL_BPS} bps (got ${total}). ` +
      'Otherwise the Genesis program refuses to finalize the launch (IncompleteFailureReallocation, 280).',
    )
  }
}

/* ------------------------------------------------------------------ */
/*  Destination checks                                                 */
/* ------------------------------------------------------------------ */

/**
 * Bucket types each behavior may target, mirroring `validate_graduation_routing`
 * in the deployed program's finalize_v2.rs: quote routing may go to an
 * Unlocked or Raydium bucket, a failure reallocation only to an Unlocked bucket.
 */
const ALLOWED_DESTINATIONS: Record<SaleBucketBehavior['__kind'], Key[]> = {
  ReallocateBaseTokensOnFailure: [Key.UnlockedBucketV2],
  SendQuoteTokenPercentage: [Key.UnlockedBucketV2, Key.RaydiumCpmmBucketV2, Key.RaydiumClmmBucketV2],
}

const KEY_LABELS: Partial<Record<Key, string>> = {
  [Key.RaydiumClmmBucketV2]: 'Raydium CLMM bucket',
  [Key.RaydiumCpmmBucketV2]: 'Raydium CPMM bucket',
  [Key.UnlockedBucketV2]: 'unlocked bucket',
}

const FLAG_FOR_KIND: Record<SaleBucketBehavior['__kind'], string> = {
  ReallocateBaseTokensOnFailure: '--failureReallocation',
  SendQuoteTokenPercentage: '--endBehavior',
}

function bucketGenesis(key: Key, account: RpcAccount): PublicKey | undefined {
  switch (key) {
    case Key.RaydiumClmmBucketV2: {
      return deserializeRaydiumClmmBucketV2(account).bucket.genesis
    }

    case Key.RaydiumCpmmBucketV2: {
      return deserializeRaydiumCpmmBucketV2(account).bucket.genesis
    }

    case Key.UnlockedBucketV2: {
      return deserializeUnlockedBucketV2(account).bucket.genesis
    }

    default: {
      return undefined
    }
  }
}

/**
 * Checks behavior destinations against the chain. The program only checks
 * them at finalize (InvalidBehaviorDestination, 269), and a bad destination
 * there leaves the launch unable to finalize until the behaviors are set again.
 *
 * Throws when a destination exists but is not a bucket of this Genesis account
 * whose type can receive the behavior. A destination that does not exist yet
 * is allowed, because a bucket's PDA can be used before the bucket is added;
 * it is returned as a warning instead. One getMultipleAccounts call.
 */
export async function checkBehaviorDestinations(
  context: Pick<Context, 'rpc'>,
  genesisAccount: PublicKey,
  behaviors: SaleBucketBehavior[],
  contextFlags: string[] = [],
): Promise<string[]> {
  const warnings: string[] = []
  if (behaviors.length === 0) return warnings

  const destinations = [...new Set(behaviors.map((b) => String(b.destinationBucket)))]
  const accounts = await context.rpc.getAccounts(destinations.map((d) => publicKey(d)))
  const byAddress = new Map(destinations.map((d, i) => [d, accounts[i]]))

  for (const behavior of behaviors) {
    const destination = String(behavior.destinationBucket)
    const flag = FLAG_FOR_KIND[behavior.__kind]
    const allowed = ALLOWED_DESTINATIONS[behavior.__kind]
    const allowedLabel = allowed.map((k) => KEY_LABELS[k]).join(' or ')
    const account = byAddress.get(destination)

    if (!account?.exists) {
      const warning = `${flag} destination ${destination} does not exist yet. Add it as an ${allowedLabel} of Genesis account ${genesisAccount} before finalizing.`
      if (!warnings.includes(warning)) warnings.push(warning)
      continue
    }

    const key = account.data[0] as Key
    if (String(account.owner) !== String(GENESIS_PROGRAM_ID) || !allowed.includes(key)) {
      throw new Error(`${flag} destination ${destination} is not an ${allowedLabel}. Add one with "${['mplx genesis bucket add-unlocked', genesisAccount, '...', ...contextFlags].join(' ')}" and use its address.`)
    }

    const owner = bucketGenesis(key, account)
    if (!owner || String(owner) !== String(genesisAccount)) {
      throw new Error(`${flag} destination ${destination} belongs to Genesis account ${owner ?? 'unknown'}, not ${genesisAccount}.`)
    }
  }

  return warnings
}

/* ------------------------------------------------------------------ */
/*  Recovery command                                                   */
/* ------------------------------------------------------------------ */

/** Public endpoints that never carry an API key. Any other RPC URL may hold one in its host, path or query. */
const PUBLIC_RPC_HOSTS = new Set([
  '127.0.0.1',
  'api.devnet.solana.com',
  'api.mainnet-beta.solana.com',
  'api.testnet.solana.com',
  'localhost',
])

function isPublicRpcUrl(rpc: string): boolean {
  try {
    const url = new URL(rpc)
    return PUBLIC_RPC_HOSTS.has(url.hostname) && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password
  } catch {
    return false
  }
}

function shellQuote(value: string): string {
  return /^[\w%+,./:=@-]+$/.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`
}

/**
 * The --config, --keypair, --payer and --rpc overrides a command was run with,
 * so a printed retry command targets the same cluster and signer. Keypair and
 * config values are file or ledger paths, so they are printed. An RPC URL can
 * contain an API key, so it is replaced by a placeholder unless it is a known
 * public endpoint.
 */
export function retryContextFlags(flags: { config?: string; keypair?: string; payer?: string; rpc?: string }): string[] {
  const result: string[] = []
  if (flags.config) result.push('--config', shellQuote(flags.config))
  if (flags.keypair) result.push('--keypair', shellQuote(flags.keypair))
  if (flags.payer) result.push('--payer', shellQuote(flags.payer))
  if (flags.rpc) result.push('--rpc', isPublicRpcUrl(flags.rpc) ? flags.rpc : "'<YOUR_RPC_URL>'")
  return result
}

/** The `mplx genesis bucket set-behaviors` command that sets these behaviors on an existing bucket. */
export function setBehaviorsCommand(
  genesisAccount: string,
  bucket: string,
  behaviors: SaleBucketBehavior[],
  contextFlags: string[] = [],
): string {
  const parts = ['mplx genesis bucket set-behaviors', genesisAccount, '--bucket', bucket]
  for (const b of behaviors) {
    parts.push(FLAG_FOR_KIND[b.__kind], `${b.destinationBucket}:${b.percentageBps}`)
  }

  parts.push(...contextFlags)
  return parts.join(' ')
}

/* ------------------------------------------------------------------ */
/*  Finalize error hints                                               */
/* ------------------------------------------------------------------ */

/**
 * Readable messages for the finalize errors added by genesis#497, plus
 * InvalidBehaviorDestination. The CLI's pinned SDK predates 277–280, so they
 * otherwise surface as raw custom errors.
 */
const FINALIZE_ERROR_HINTS: Record<number, string> = {
  269: 'InvalidBehaviorDestination: a behavior destination is not a bucket of this Genesis account that can receive it. --endBehavior must point at an unlocked (or Raydium) bucket of this launch and --failureReallocation at an unlocked bucket. A bucket missing from the finalize bucket list also causes this.',
  277: 'IncompleteQuoteRouting: a launch pool or presale bucket\'s end behaviors (--endBehavior) do not total exactly 10000 bps.',
  278: 'MissingFailureReallocationBehavior: a bucket with --minimumQuoteTokenThreshold has no --failureReallocation.',
  279: 'MissingCancelReallocationBehavior: a cancelable claim schedule has no ReallocateBaseTokensOnCancel behavior.',
  280: 'IncompleteFailureReallocation: a threshold bucket\'s --failureReallocation percentages do not total exactly 10000 bps.',
}

/**
 * Pulls the custom error code raised by the Genesis program itself. Only the
 * runtime's "Program <GENESIS_ID> failed: custom program error: 0x…" log line
 * counts, so codes from other programs in the same transaction (or unrelated
 * numbers in the message) are ignored.
 */
function genesisErrorCode(error: unknown): number | undefined {
  const parts: string[] = [error instanceof Error ? error.message : String(error)]
  const logs = (error as { logs?: unknown } | null)?.logs
  if (Array.isArray(logs)) parts.push(...logs.map(String))

  const pattern = new RegExp(`Program ${GENESIS_PROGRAM_ID} failed: custom program error: (0x[\\dA-Fa-f]+)`)
  const match = parts.join('\n').match(pattern)
  return match ? Number.parseInt(match[1], 16) : undefined
}

const setBehaviorsFix = (contextFlags: string[]) =>
  `so the behaviors can still be fixed with "${['mplx genesis bucket set-behaviors <GENESIS> --bucket <BUCKET> ...', ...contextFlags].join(' ')}" before finalizing again.`

// 279 is raised for claim schedule buckets, which set-behaviors does not support.
const CLAIM_SCHEDULE_FIX = 'but the CLI cannot set this behavior. Set it with setClaimScheduleBucketV2Behaviors from the @metaplex-foundation/genesis SDK before finalizing again.'

/** Returns a readable hint when the Genesis program failed with 269 or 277–280, else undefined. */
export function finalizeErrorHint(error: unknown, contextFlags: string[] = []): string | undefined {
  const code = genesisErrorCode(error)
  if (code === undefined) return undefined

  const hint = FINALIZE_ERROR_HINTS[code]
  if (!hint) return undefined

  return `${hint} The Genesis account is not finalized, ${code === 279 ? CLAIM_SCHEDULE_FIX : setBehaviorsFix(contextFlags)}`
}
