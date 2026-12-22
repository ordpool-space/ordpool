import { EsploraNotReadyError, READYZ_POLL_MS } from './rbitcoin-readiness';

/** What runMainUpdateLoop does after an exception. */
export interface MainLoopRetry {
  /** `none`: nothing is logged. */
  level: 'none' | 'debug' | 'warn';
  message: string | null;
  /** Delay before the next run. */
  delayMs: number;
  /** Mark the mempool out of sync (mempool.setOutOfSync). */
  outOfSync: boolean;
}

/** Failures in a row from which upstream mempool logs at warn and marks the mempool out of sync. */
const WARN_FROM_COUNT = 5;

/**
 * The retry after a failed main loop run. A real error keeps upstream
 * mempool's behaviour (debug for the first four in a row, then warn with the
 * stack and out of sync, retry after `retryIntervalSec`). A closed rbitcoin
 * readiness gate is a known state whose changes the gate logs itself
 * (rbitcoin-readiness.ts), so it logs nothing and the loop waits one /readyz
 * poll; the out-of-sync mark follows the same count as any failure.
 */
export function mainLoopRetry(e: unknown, retryCount: number, retryIntervalSec: number): MainLoopRetry {
  const outOfSync = retryCount >= WARN_FROM_COUNT;
  if (e instanceof EsploraNotReadyError) {
    return { level: 'none', message: null, delayMs: READYZ_POLL_MS, outOfSync };
  }
  let message = `Exception in runMainUpdateLoop() (count: ${retryCount}). Retrying in ${retryIntervalSec} sec.`;
  message += ` Reason: ${(e instanceof Error ? e.message : e)}.`;
  const stack = (e as { stack?: string } | null)?.stack;
  if (stack) {
    message += ` Stack trace: ${stack}`;
  }
  return { level: outOfSync ? 'warn' : 'debug', message, delayMs: 1000 * retryIntervalSec, outOfSync };
}
