import { txSignatureToString } from '../util.js'
import { UmiSendAndConfirmResponse } from './sendAllTransactionsAndConfirm.js'

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : JSON.stringify(error)
}

/**
 * Returns the signature of a confirmed transaction, or throws.
 *
 * umiSendAndConfirmTransaction does not throw when a transaction expires or
 * fails on-chain; it returns `confirmed: false`. Use this before reporting that
 * a transaction took effect.
 */
export function requireConfirmed(result: UmiSendAndConfirmResponse, label: string): string {
  const signature = txSignatureToString(result.transaction.signature as Uint8Array)
  if (!result.confirmation?.confirmed) {
    const error = result.confirmation?.error
    throw new Error(`${label} transaction ${signature} was not confirmed${error ? `: ${describeError(error)}` : ''}`)
  }

  return signature
}
