import { inject, Injectable } from '@angular/core';
import { combineLatest, Observable, of } from 'rxjs';
import { catchError, distinctUntilChanged, map, shareReplay, switchMap } from 'rxjs/operators';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { StateService } from '@app/services/state.service';
import { logTxSize } from 'ordpool-parser';
import { coinbasePlaceholder } from './coinbase-placeholder';

/**
 * The coinbase placeholder of each projected block. Its size is the latest
 * mined block's coinbase, read from that block (two small requests per new
 * block, both immutable once the block is mined); its value is the
 * projected block's subsidy plus its fees.
 *
 * Until the latest coinbase is known, or when it cannot be read, there is no
 * placeholder: a guessed size would be a made-up number.
 */
@Injectable({ providedIn: 'root' })
export class CoinbasePlaceholderService {
  private readonly state = inject(StateService);
  private readonly electrs = inject(ElectrsApiService);

  /** The vsize of the latest mined block's coinbase, null while unknown. */
  readonly latestCoinbaseVsize$: Observable<number | null> = this.state.blocks$.pipe(
    map((blocks) => blocks[0]?.id),
    distinctUntilChanged(),
    switchMap((hash) => !hash ? of(null) : this.electrs.getBlockTxId$(hash, 0).pipe(
      switchMap((txid) => this.electrs.getTransaction$(txid)),
      // vsize is weight / 4 rounded up (BIP 141).
      map((tx) => Math.ceil(tx.weight / 4)),
      catchError(() => of(null)),
    )),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** The placeholder for projected block `index` (0 is the next block), null while unknown. */
  placeholder$(index: number): Observable<TransactionStripped | null> {
    return combineLatest([this.latestCoinbaseVsize$, this.state.mempoolBlocks$, this.state.blocks$]).pipe(
      map(([vsize, mempoolBlocks, blocks]) => {
        const projected = mempoolBlocks[index];
        const tip = blocks[0]?.height;
        if (vsize == null || !projected || tip == null) {
          return null;
        }
        return coinbasePlaceholder(vsize, tip + 1 + index, projected.totalFees);
      }),
      // The fees change with every mempool update; the value matters only for
      // the Bitmap layout's square, which changes only with logTxSize.
      distinctUntilChanged((a, b) => a?.vsize === b?.vsize && (a ? logTxSize(a.value) : 0) === (b ? logTxSize(b.value) : 0)),
    );
  }
}
