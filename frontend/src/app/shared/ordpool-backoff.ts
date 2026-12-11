import { HttpErrorResponse } from '@angular/common/http';
import { concatMap, map, MonoTypeOperatorFunction, Observable, range, repeat, retry, throwError, timer } from 'rxjs';

// HACK -- Ordpool: one rule for every place the frontend asks again.
//
// Asked again: a network failure (status 0) and a gateway that did not get an
// answer in time (502, 504). Never asked again: 503 (the server says it is
// busy or still indexing: Retry-After, the visitor's "Try again"), 501, and
// every 4xx (the same request gets the same answer). Each wait doubles with
// half of it random, up to a cap, and the number of attempts is bounded: an
// open tab never polls forever, and tabs that failed together do not come
// back together.

/** Whether `error` may succeed when the same request is sent again. */
export function isRetryable(error: unknown): boolean {
  const status = error instanceof HttpErrorResponse ? error.status : (error as { status?: unknown })?.status;
  return status === 0 || status === 502 || status === 504;
}

/** Wait before attempt `attempt` (0 for the first repeat): min(cap, base * 2^attempt), half fixed, half random. */
export function backoffDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  const cap = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(cap / 2 + random() * (cap / 2));
}

export interface BackoffOptions {
  /** How many times at most the request is sent again. */
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
  /** Extra condition to give up early (e.g. the transaction got confirmed). */
  giveUp?: (error: unknown) => boolean;
}

/** retry() under the rule above: only retryable errors, bounded, with backoff. */
export function retryWithBackoff<T>(o: BackoffOptions): MonoTypeOperatorFunction<T> {
  return retry<T>({
    count: o.maxAttempts,
    delay: (error: unknown, retryCount: number): Observable<number> => {
      if (!isRetryable(error) || o.giveUp?.(error)) {
        return throwError(() => error);
      }
      return timer(backoffDelayMs(retryCount - 1, o.baseMs, o.maxMs));
    },
  });
}

/** repeat() for polling until an answer is good enough: at most `maxAttempts` polls in all, with backoff between them. */
export function repeatWithBackoff<T>(o: Omit<BackoffOptions, 'giveUp'>): MonoTypeOperatorFunction<T> {
  return repeat<T>({
    count: o.maxAttempts,
    delay: (repeatCount: number) => timer(backoffDelayMs(repeatCount - 1, o.baseMs, o.maxMs)),
  });
}

/** Ticks for a poll: `maxAttempts` of them, the waits growing from `baseMs` to `maxMs` with jitter; emits the tick number. */
export function backoffTicks(o: Omit<BackoffOptions, 'giveUp'>): Observable<number> {
  return range(0, o.maxAttempts).pipe(
    concatMap((i) => timer(backoffDelayMs(i, o.baseMs, o.maxMs)).pipe(map(() => i))),
  );
}
