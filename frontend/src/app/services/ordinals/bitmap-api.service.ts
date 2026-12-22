import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { catchError, concat, defer, filter, map, Observable, of, retry, shareReplay, switchMap, take, tap, throwError, timer } from 'rxjs';

import { StateService } from '../state.service';

export interface BitmapResponse {
  height: number;
  hash: string;
  sizes: number[];
}

/**
 * What the viewer can honestly say about a claim.
 *
 * `not-mined` is a fact about the chain: the claimed block does not exist
 * yet. `failed` is a fact about us: the block exists and our server could
 * not hand over its transactions. The two must never read the same,
 * because only the second one is worth retrying.
 */
export type BitmapResult =
  | { kind: 'ready'; data: BitmapResponse }
  | { kind: 'not-mined' }
  | { kind: 'failed' };

/** Our server answered, but with nothing for a block that exists. */
class EmptyAnswerError extends Error {}

/** Our server says the block is past its tip, and no tip of ours says otherwise. */
class NotMinedAnswer extends Error {}

/**
 * Whether this service asks again after `error`. Only the answers the HTTP
 * retry interceptor leaves alone and that can change on their own: an empty
 * answer from a server whose tip is behind ours, and a 503 (tip not known
 * yet after a restart, RPC failure). A network failure, 502 and 504 are
 * already sent again by the interceptor (shared/ordpool-backoff.ts); a 4xx
 * gets the same answer every time.
 */
function isWorthAskingAgain(error: unknown): boolean {
  return error instanceof EmptyAnswerError
    || (error instanceof HttpErrorResponse && error.status === 503);
}

@Injectable({ providedIn: 'root' })
export class BitmapApiService {

  private http = inject(HttpClient);
  private stateService = inject(StateService);

  /**
   * Retries after the first attempt, and the delay before the first of
   * them; each later retry waits twice as long as the one before. A policy
   * choice rather than a measurement: long enough to ride out a backend
   * restart, short enough that a reader who is going to see an error sees
   * it within seconds.
   */
  static readonly retries = 2;
  static readonly retryBaseMs = 1_000;

  /**
   * Confirmations below which a block can still be replaced by a reorg.
   * The same depth the server uses to mark its answer immutable
   * (`$getBitmap` in backend ordpool.routes.ts).
   */
  static readonly settledDepth = 6;

  /**
   * Per-session cache keyed by claimed block height. Only settled answers
   * are kept: a failure, a "not mined" and a block too close to the tip are
   * dropped, so the next viewer, or the reader's own retry, asks again
   * instead of inheriting them.
   */
  private cache = new Map<number, Observable<BitmapResult>>();

  getBitmap(height: number): Observable<BitmapResult> {
    // The chain tip settles the one case the server's answer cannot: a
    // height beyond it is a block that has not been mined, so there is
    // nothing to fetch. latestBlockHeight = -1 means the tip is not known
    // yet; then the request goes out and its answer decides.
    const tip = this.stateService.latestBlockHeight;
    if (tip >= 0 && height > tip) {
      return this.notMinedUntilTipReaches(height);
    }
    const cached = this.cache.get(height);
    if (cached) {
      return cached;
    }
    const result$ = defer(() => this.http.get<BitmapResponse | null>(`/api/v1/ordpool/bitmap/${height}`)).pipe(
      // The server answers 200 null for a block past ITS chain tip. Read
      // against our tip at the moment the answer arrives: a block our tip
      // already includes means the server is behind, which is no fact about
      // the block and is asked again; otherwise (our tip not known yet, or
      // also below the height) the block has not been mined. Every block
      // carries at least its coinbase, so an empty list is a non-answer too.
      map((data) => {
        if (data === null) {
          const known = this.stateService.latestBlockHeight;
          if (known < 0 || height > known) {
            throw new NotMinedAnswer();
          }
          throw new EmptyAnswerError(`no transactions returned for block ${height}`);
        }
        if (data.sizes.length === 0) {
          throw new EmptyAnswerError(`no transactions returned for block ${height}`);
        }
        return data;
      }),
      retry({
        count: BitmapApiService.retries,
        delay: (error, attempt) => isWorthAskingAgain(error)
          ? timer(BitmapApiService.retryBaseMs * 2 ** (attempt - 1))
          : throwError(() => error),
      }),
      map((data): BitmapResult => ({ kind: 'ready', data })),
      tap(() => {
        const known = this.stateService.latestBlockHeight;
        if (known < 0 || known - height < BitmapApiService.settledDepth) {
          this.cache.delete(height);
        }
      }),
      catchError((err: unknown) => {
        this.cache.delete(height);
        if (err instanceof NotMinedAnswer) {
          return this.notMinedUntilTipReaches(height);
        }
        console.error(`bitmap data for block ${height} could not be loaded`, err);
        return of<BitmapResult>({ kind: 'failed' });
      }),
      shareReplay({ refCount: false, bufferSize: 1 }),
    );
    this.cache.set(height, result$);
    return result$;
  }

  /**
   * "Not mined" now, and the block itself once our chain tip reaches its
   * height: a reader who keeps the page open sees the land appear when the
   * block is mined, without a reload.
   */
  private notMinedUntilTipReaches(height: number): Observable<BitmapResult> {
    return concat(
      of<BitmapResult>({ kind: 'not-mined' }),
      this.stateService.chainTip$.pipe(
        filter((tip) => tip >= height),
        take(1),
        switchMap(() => this.getBitmap(height)),
      ),
    );
  }
}
