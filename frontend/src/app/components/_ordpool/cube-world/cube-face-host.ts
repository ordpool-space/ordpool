import { formatNumber } from '@angular/common';
import { inject, Injectable, LOCALE_ID } from '@angular/core';
import { BehaviorSubject, combineLatest, distinctUntilChanged, firstValueFrom, map, of, switchMap } from 'rxjs';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { PriceService } from '@app/services/price.service';
import { StateService } from '@app/services/state.service';
import { FeeRoundingPipe } from '@app/shared/pipes/fee-rounding/fee-rounding.pipe';
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
import { fiatOf } from '../calm-form';
import { FiatRate, fiatRate$, hasBlockPrices, minedRate$ } from '../fiat-available';
import { CubeFaceDetailLoader } from './cube-face-detail';
import { FaceTx } from './cube-face-content';
import { FaceHost } from './cube-faces';

/** What a cube world tells its faces about its cubes. */
export interface FaceWorld {
  /** The summary of the transaction cube `id` stands for, or undefined. */
  summary(id: string): TransactionStripped | undefined;
  /** The block's height, null for a block not yet mined. */
  height(): number | null;
  /** The cube's colour (linear RGB). */
  color(id: string): readonly [number, number, number] | undefined;
  /** Loads a transaction in full; null for the backend's. */
  loadTransaction: ((txid: string) => Promise<Transaction>) | null;
  /** A face changed: the view needs drawing again. */
  changed(): void;
}

/**
 * Makes the FaceHost of a cube world (the block's field, the bitmap): the
 * same faces wherever cubes stand for transactions, with the reader's
 * locale and rate unit, and the backend's and ord's answers.
 */
@Injectable({ providedIn: 'root' })
export class CubeFaceHosts {
  private locale = inject(LOCALE_ID);
  private stateService = inject(StateService);
  private electrs = inject(ElectrsApiService);
  private ordApi = inject(OrdApiService);
  private priceService = inject(PriceService);

  create(world: FaceWorld): FaceHost {
    const feeRounding = new FeeRoundingPipe(this.locale);
    // Every cube of a mined block shares its block's time, so the first loaded
    // transaction tells the price of all of them.
    const block$ = new BehaviorSubject<{ height: number; time: number } | null>(null);
    const blockRate$ = block$.pipe(
      switchMap((block) => (block
        ? minedRate$(this.stateService, this.priceService, block.time).pipe(map((rate) => ({ height: block.height, rate })))
        : of(null))),
    );
    let live: FiatRate | null = null;
    let mined: { height: number; rate: FiatRate | null } | null = null;
    const loadTransaction = world.loadTransaction ?? ((txid: string) => firstValueFrom(this.electrs.getTransaction$(txid)));
    const loader = new CubeFaceDetailLoader(
      async (txid) => {
        const tx = await loadTransaction(txid);
        const { block_height: height, block_time: time } = tx.status;
        if (height !== undefined && time !== undefined && block$.value?.height !== height) block$.next({ height, time });
        return tx;
      },
      (block, tx) => this.runeName(block, tx),
    );
    return {
      tx: (id): FaceTx | null => {
        const t = world.summary(id);
        if (!t || isCoinbasePlaceholder(t.txid)) return null;
        return { txid: t.txid, fee: t.fee, vsize: t.vsize, value: t.value, rate: t.rate, flags: t.flags ? BigInt(t.flags) : 0n };
      },
      height: () => world.height(),
      network: () => this.stateService.network,
      color: (id) => world.color(id),
      rate: (r) => (this.stateService.rateUnits$.value === 'wu'
        ? [feeRounding.transform(r / 4), 'sat/WU']
        : [feeRounding.transform(r), 'sat/vB']),
      num: (n) => formatNumber(n, this.locale, '1.0-0'),
      fiat: (sats) => {
        const height = world.height();
        if (height === null || !hasBlockPrices(this.stateService)) { return fiatOf(live, sats); }
        // Where blocks have a price, their cubes never borrow the live rate or another block's.
        return fiatOf(mined?.height === height ? mined.rate : null, sats);
      },
      watchFiat: (changed) => {
        const watching = combineLatest([fiatRate$(this.stateService), blockRate$]).pipe(
          distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        ).subscribe(([liveNow, minedNow]) => {
          live = liveNow;
          mined = minedNow;
          changed();
        });
        return () => watching.unsubscribe();
      },
      url: (txid) => `${this.stateService.env.MEMPOOL_WEBSITE_URL}/tx/${txid}`,
      detail: (txid, artifacts) => loader.load(txid, world.height(), this.stateService.network, artifacts),
      font: getComputedStyle(document.body).fontFamily || 'sans-serif',
      changed: () => world.changed(),
    };
  }

  /** A rune id's spaced name, or null: the face then shows the rune's id. */
  private async runeName(block: bigint, tx: number): Promise<string | null> {
    try {
      const lookup = await firstValueFrom(this.ordApi.getRuneLookup(block, tx));
      return lookup.rune?.entry.spaced_rune ?? null;
    } catch {
      // ord gave no answer: the face shows the rune's id instead.
      return null;
    }
  }
}
