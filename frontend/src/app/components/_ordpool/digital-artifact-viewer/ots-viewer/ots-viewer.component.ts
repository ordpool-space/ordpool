import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, Input, OnChanges, OnDestroy } from '@angular/core';
import { catchError, distinctUntilChanged, Observable, of, Subject, switchMap, takeUntil } from 'rxjs';

import { OrdpoolApiService, OrdpoolOtsRow } from '../../../../services/ordinals/ordpool-api.service';
import { PriceService } from '../../../../services/price.service';
import { StateService } from '../../../../services/state.service';
import { moneyOf } from '../../calm-form';
import { FiatRate, fiatRate$, minedRate$ } from '../../fiat-available';
import { OTS_FALLBACK_CALENDARS } from '../../ots-stamp-verify/ots-store.service';

/*
Test cases:

- Calendar commit (alice): https://ordpool.space/tx/8d8ce7ac7b68335a040243f31e7e3a2ba8fb82166ca569e7c8b80361b90e8b9f
- Random non-OTS tx (no panel): https://ordpool.space/tx/2bb85f4b004be6da54f766c17c1e855187327112c231ef2ff35ebad0ea67c69e
*/

/** Static nickname → calendar URL map. The fallback list in
 *  ots-store.service mirrors the backend's ots-calendars.json, so it's
 *  the right source for a stable lookup without a second network round
 *  trip. */
const CALENDAR_URL_BY_NICKNAME = new Map<string, string>(
  OTS_FALLBACK_CALENDARS.map(c => [c.nickname, c.url]),
);

/**
 * Tiny tx-page panel that renders ONLY when the tx is a known
 * OpenTimestamps calendar commit. Talks to /api/v1/ordpool/ots/tx/:txid;
 * silent on null answers so the panel disappears for non-OTS txs.
 */
@Component({
  selector: 'app-ots-viewer',
  templateUrl: './ots-viewer.component.html',
  styleUrls: ['./ots-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class OtsViewerComponent implements OnChanges, OnDestroy {

  private api = inject(OrdpoolApiService);
  private state = inject(StateService);
  private prices = inject(PriceService);
  private cdr = inject(ChangeDetectorRef);
  private destroy$ = new Subject<void>();
  private txid$ = new Subject<string>();

  row: OrdpoolOtsRow | null = null;
  loaded = false;

  /** The rate the rest of the transaction page uses: the block's, before that the live one. */
  rate$: Observable<FiatRate | null> = of(null);
  readonly money = moneyOf;

  /** Tristate from `TransactionExtended.isOtsCommit`:
   *  - `true`  → tx is a known OTS calendar commit; fetch the row.
   *  - `false` → server already confirmed tx is NOT OTS; skip the network
   *              call entirely (avoids logging a 404 to the browser console
   *              for every rune / inscription / random OP_RETURN tx).
   *  - `null` / `undefined` → unknown; fall back to fetching and let
   *              the null-row path silently no-op. */
  @Input() isOtsCommit: boolean | null | undefined;
  @Input() txid: string | undefined;

  // WARNING -- when this component migrates to signals/effects: per-Input
  // setters fire INDEPENDENTLY in template-binding order, so a setter that
  // reads sibling Inputs sees a stale value on the first paint. (Concrete
  // example here: txid was set before isOtsCommit, and the gate on
  // `_isOtsCommit === false` missed its short-circuit window -- the API
  // call had already fired by the time the false value arrived.) ngOnChanges
  // batches all Input changes into one SimpleChanges callback per CD pass,
  // which is exactly the synchronisation we want. If/when you replace this
  // with input() signals + effect(), make sure the effect reads BOTH inputs
  // and runs as a single reaction -- don't split into one effect per input.
  ngOnChanges(): void {
    if (!this.txid || this.isOtsCommit === false) {
      this.row = null;
      this.loaded = true;
      this.cdr.markForCheck();
      return;
    }
    this.loaded = false;
    this.txid$.next(this.txid);
    this.cdr.markForCheck();
  }

  constructor() {
    this.txid$.pipe(
      distinctUntilChanged(),
      switchMap(txid => this.api.getOtsTx$(txid).pipe(
        catchError(() => of(null)),  // network/5xx -> just don't render the panel
      )),
      takeUntil(this.destroy$),
    ).subscribe(row => {
      this.row = row;
      this.rate$ = row?.blocktime ? minedRate$(this.state, this.prices, row.blocktime) : fiatRate$(this.state);
      this.loaded = true;
      this.cdr.markForCheck();
    });
  }

  /** Public homepage URL of the calendar that broadcast this commit
   *  (e.g., `https://bob.btc.calendar.opentimestamps.org`), or null
   *  when we don't recognise the nickname. */
  get calendarUrl(): string | null {
    return this.row ? (CALENDAR_URL_BY_NICKNAME.get(this.row.calendar) ?? null) : null;
  }

  /** Human-readable elapsed time between `firstSeenAt` (mempool entry)
   *  and `confirmedAt` (block landing). Returns null for unconfirmed
   *  commits. Format: "1d 4h" / "23m 7s" / "42s". */
  get confirmationLatency(): string | null {
    if (!this.row?.firstSeenAt || !this.row?.confirmedAt) return null;
    const ms = new Date(this.row.confirmedAt).getTime() - new Date(this.row.firstSeenAt).getTime();
    if (!Number.isFinite(ms) || ms < 0) return null;
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ${sec % 60}s`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ${min % 60}m`;
    const day = Math.floor(hr / 24);
    return `${day}d ${hr % 24}h`;
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
