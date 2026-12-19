import { publicKey } from '@metaplex-foundation/umi'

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

/**
 * Readable messages for the finalize errors added by genesis#497. The CLI's
 * pinned SDK predates them, so they otherwise surface as raw custom errors.
 */
const FINALIZE_ERROR_HINTS: Record<number, string> = {
  277: 'IncompleteQuoteRouting: a launch pool or presale bucket\'s end behaviors (--endBehavior) do not total exactly 10000 bps.',
  278: 'MissingFailureReallocationBehavior: a bucket with --minimumQuoteTokenThreshold has no --failureReallocation.',
  279: 'MissingCancelReallocationBehavior: a cancelable claim schedule has no ReallocateBaseTokensOnCancel behavior.',
  280: 'IncompleteFailureReallocation: a threshold bucket\'s --failureReallocation percentages do not total exactly 10000 bps.',
}

/** Returns a readable hint when an error carries one of the finalize codes 277–280, else undefined. */
export function finalizeErrorHint(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error)
  const match = message.match(/custom program error: (0x[\dA-Fa-f]+|\d+)/) ?? message.match(/\bcode[ :]+(\d+)\b/i)
  if (!match) return undefined

  const raw = match[1]
  const code = raw.startsWith('0x') ? Number.parseInt(raw, 16) : Number(raw)
  const hint = FINALIZE_ERROR_HINTS[code]
  if (!hint) return undefined

  return `${hint} The Genesis account is not finalized, so the bucket's behaviors can still be fixed (setLaunchPoolBucketV2Behaviors / setPresaleBucketV2Behaviors) before finalizing again.`
}
