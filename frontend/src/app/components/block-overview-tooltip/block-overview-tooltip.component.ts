// HACK -- Ordpool: OnDestroy, AfterViewInit and NgZone are added for the
// tooltip-re-placement ResizeObserver (see the HACK blocks below).
import { Component, ElementRef, ViewChild, Input, OnChanges, OnDestroy, AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, NgZone, inject } from '@angular/core';
import { Position } from '@components/block-overview-graph/sprite-types.js';
import { Price } from '@app/services/price.service';
import { TransactionStripped } from '@interfaces/node-api.interface.js';
import { Filter, FilterMode, TransactionFlags, toFilters } from '@app/shared/filters.utils';
import { Block } from '@interfaces/electrs.interface.js';
import { DigitalArtifact, DigitalArtifactAnalyserService, OrdpoolTransactionFlags, ordpoolFlagsShownAt } from 'ordpool-parser';
import { StateService } from '@app/services/state.service'; // HACK -- Ordpool flag windows
import { formatSats, isSatAmount, satAmountParts, SatAmountParts } from 'ordpool-sdk'; // HACK -- Ordpool: sats when small, BTC when large
import { FiatRate, blockRate, fiatRate$ } from '../_ordpool/fiat-available'; // HACK -- Ordpool: the live rate
import { fiatOf } from '../_ordpool/calm-form'; // HACK -- Ordpool: the live rate
import { Observable, catchError, of, startWith, switchMap, timer } from 'rxjs';
import { DigitalArtifactsFetcherService } from '@app/services/ordinals/digital-artifacts-fetcher.service';
import { computeTooltipPosition } from './block-overview-tooltip.position';
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder'; // HACK -- Ordpool coinbase placeholder

/** HACK -- Ordpool 3D view: a docked tooltip waits this long on a transaction before it loads it. */
const DOCKED_LOAD_DELAY_MS = 250;

@Component({
  selector: 'app-block-overview-tooltip',
  templateUrl: './block-overview-tooltip.component.html',
  styleUrls: ['./block-overview-tooltip.component.scss'],
  standalone: false,
})
// HACK -- Ordpool: AfterViewInit + OnDestroy are added for the ResizeObserver
// that re-places the tooltip when its async Digital Artifacts preview grows it.
export class BlockOverviewTooltipComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() tx: TransactionStripped | void;
  @Input() relativeTime?: number;
  @Input() cursorPosition: Position;
  @Input() clickable: boolean;
  @Input() auditEnabled: boolean = false;
  @Input() blockConversion: Price;
  @Input() filterFlags: bigint | null = null;
  @Input() filterMode: FilterMode = 'and';
  // HACK -- Ordpool flag windows: the block the tx is in, null while it is unconfirmed
  @Input() blockHeight: number | null = null;

  // HACK -- Ordpool 3D view: the tooltip stands in the walk's panel, which places it, instead of at a cursor.
  @Input() docked = false;

  private digitalArtifactsFetcher = inject(DigitalArtifactsFetcherService);
  private stateService = inject(StateService); // HACK -- Ordpool flag windows
  digitalArtifacts$: Observable<DigitalArtifact[]> = of(null);
  // HACK -- Ordpool: the unit the reader picked with a click on an amount
  viewAmountMode$ = this.stateService.viewAmountMode$;
  liveRate$ = fiatRate$(this.stateService);
  currency$ = this.stateService.fiatCurrency$;

  txid = '';
  // HACK -- Ordpool coinbase placeholder: the tooltip shows the place reserved for the coinbase
  coinbasePlaceholder = false;
  time: number = 0;
  fee = 0;
  value = 0;
  vsize = 1;
  feeRate = 0;
  effectiveRate;
  acceleration;
  hasEffectiveRate: boolean = false;
  timeMode: 'mempool' | 'mined' | 'missed' | 'after' = 'mempool';
  filters: Filter[] = [];
  activeFilters: { [key: string]: boolean } = {};
  // HACK -- Ordpool: surfaced separately so the Digital Artifacts cell
  // can render an OTS line and suppress the misleading "None" message
  // (OTS isn't parser-derivable; the parser-based fetcher returns []).
  isOtsCommit: boolean = false;

  tooltipPosition: Position = { x: 0, y: 0 };
  /** Output of `computeTooltipPosition`'s size middleware: the viewport
   *  room available on the chosen side, so the tooltip can shrink in
   *  cramped layouts instead of flipping far from the cursor. */
  tooltipMaxWidth: number | null = null;
  tooltipMaxHeight: number | null = null;

  @ViewChild('tooltip') tooltipElement: ElementRef<HTMLCanvasElement>;

  // HACK -- Ordpool: START tooltip re-placement on async growth.
  // The Digital Artifacts inscription preview loads asynchronously and grows the
  // tooltip downward after it is first placed. lastCursor + a ResizeObserver let
  // us re-run placement on that growth so the tooltip flips above the cursor
  // instead of running off the bottom of the viewport.
  /** Last cursor position, so the ResizeObserver can re-place the tooltip
   *  against the same cursor when its content grows. */
  private lastCursor: Position | null = null;
  private resizeObserver?: ResizeObserver;
  // HACK -- Ordpool: END

  constructor(
    private cd: ChangeDetectorRef,
    // HACK -- Ordpool: NgZone, so the ResizeObserver callback re-enters Angular.
    private zone: NgZone,
  ) {}

  // HACK -- Ordpool: START ResizeObserver lifecycle for tooltip re-placement.
  ngAfterViewInit(): void {
    // The tooltip reaches its final height AFTER placement: the current tx's
    // rows render after this change-detection pass, and the Digital Artifacts
    // inscription preview loads asynchronously and grows the tooltip downward.
    // Re-run placement whenever the rendered size changes so a tooltip that no
    // longer fits below the cursor flips above it (where there is room) instead
    // of overflowing the viewport bottom.
    if (typeof ResizeObserver === 'undefined' || !this.tooltipElement) {
      return;
    }
    this.resizeObserver = new ResizeObserver(() => {
      this.zone.run(() => this.placeAgainstCursor());
    });
    this.resizeObserver.observe(this.tooltipElement.nativeElement);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }
  // HACK -- Ordpool: END

  ngOnChanges(changes): void {
    if (changes.cursorPosition && changes.cursorPosition.currentValue) {
      // HACK -- Ordpool: remember the cursor and delegate to placeAgainstCursor,
      // which the ResizeObserver also calls when the tooltip grows.
      this.lastCursor = {
        x: changes.cursorPosition.currentValue.x,
        y: changes.cursorPosition.currentValue.y,
      };
      this.placeAgainstCursor();
    }

    // HACK -- Ordpool coinbase placeholder: the reserved place says what it is, nothing more.
    this.coinbasePlaceholder = !!this.tx && isCoinbasePlaceholder(this.tx.txid);
    if (this.coinbasePlaceholder) {
      this.cd.markForCheck();
      return;
    }

    if (this.tx && (changes.tx || changes.filterFlags || changes.filterMode)) {
      this.txid = this.tx.txid || '';
      this.time = this.tx.time || 0;
      this.fee = this.tx.fee || 0;
      this.value = this.tx.value || 0;
      this.vsize = this.tx.vsize || 1;
      this.feeRate = this.fee / this.vsize;
      this.effectiveRate = this.tx.rate;
      /* HACK -- Ordpool flag windows: replaced by the line below
      const txFlags = BigInt(this.tx.flags) || 0n;
      */
      // The stored flags are the parser's answer; a tag that cannot be meaningful at this block is not shown.
      const txFlags = ordpoolFlagsShownAt(BigInt(this.tx.flags) || 0n, this.blockHeight, this.stateService.network);
      // HACK -- Ordpool: bit 81 is preserved across the JSON Number
      // round-trip even though the lower bits get quantized to ~2^29.
      this.isOtsCommit = (txFlags & OrdpoolTransactionFlags.ordpool_ots) !== 0n;
      this.acceleration = this.tx.acc || (txFlags & TransactionFlags.acceleration);
      this.hasEffectiveRate = this.tx.acc || !(Math.abs((this.fee / this.vsize) - this.effectiveRate) <= 0.1 && Math.abs((this.fee / Math.ceil(this.vsize)) - this.effectiveRate) <= 0.1)
        || (txFlags && (txFlags & (TransactionFlags.cpfp_child | TransactionFlags.cpfp_parent)) > 0n);
      this.filters = this.tx.flags ? toFilters(txFlags).filter(f => f.tooltip) : [];
      this.activeFilters = {};
      for (const filter of this.filters) {
        if (this.filterFlags && (this.filterFlags & BigInt(filter.flag))) {
          this.activeFilters[filter.key] = true;
        }
      }

      if (!this.relativeTime) {
        this.timeMode = 'mempool';
      } else {
        if (this.tx?.context === 'actual' || this.tx?.status === 'found') {
          this.timeMode = 'mined';
        } else {
          const time = this.relativeTime || Date.now();
          if (this.time <= time) {
            this.timeMode = 'missed';
          } else {
            this.timeMode = 'after';
          }
        }
      }

      this.cd.markForCheck();

      // HACK -- fetch artifacts for tooltip
      if (this.tx && DigitalArtifactAnalyserService.hasAnyOrdpoolFlag(this.tx)) {
        const txid = this.txid;
        // Docked, it follows the walker past many cubes: only one that stays in front loads its transaction.
        const artifacts$ = this.docked
          ? timer(DOCKED_LOAD_DELAY_MS).pipe(switchMap(() => this.digitalArtifactsFetcher.fetchArtifacts(txid)))
          : this.digitalArtifactsFetcher.fetchArtifacts(txid);
        this.digitalArtifacts$ = artifacts$.pipe(
          startWith(undefined),
          catchError(err => of(null))
        );
      }
      else {
        this.digitalArtifacts$ = of([]);
      }
    }
  }

  /**
   * HACK -- Ordpool: place the tooltip against {@link lastCursor} using its
   * CURRENT rendered size. Called both when the cursor moves (ngOnChanges) and
   * when the tooltip grows (ResizeObserver). Uses `scrollHeight` for the height
   * so the flip decision sees the natural content height even while a
   * `max-height` clamp is applied, and only writes when the result changes, so
   * re-clamping the box does not feed a ResizeObserver loop.
   */
  private placeAgainstCursor(): void {
    if (!this.lastCursor) {
      return;
    }
    const { x: cursorX, y: cursorY } = this.lastCursor;

    if (!this.tooltipElement) {
      this.tooltipPosition = { x: cursorX + 10, y: cursorY + 10 };
      return;
    }

    const el = this.tooltipElement.nativeElement;
    // HACK -- Ordpool: cursor x/y are viewport-relative (set by the canvas
    // parent via canvas.getBoundingClientRect()), the tooltip is
    // `position: fixed`, so the algorithm operates purely in viewport space.
    // No offsetParent reads (which return null for fixed-positioned elements).
    const placed = computeTooltipPosition({
      cursor: { x: cursorX, y: cursorY },
      tooltip: { width: el.getBoundingClientRect().width, height: el.scrollHeight },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    });

    if (
      placed.x === this.tooltipPosition.x &&
      placed.y === this.tooltipPosition.y &&
      placed.maxWidth === this.tooltipMaxWidth &&
      placed.maxHeight === this.tooltipMaxHeight
    ) {
      return;
    }

    this.tooltipPosition = { x: placed.x, y: placed.y };
    this.tooltipMaxWidth = placed.maxWidth;
    this.tooltipMaxHeight = placed.maxHeight;
    this.cd.markForCheck();
  }

  /**
   * HACK -- Ordpool: an amount as the family writes it, in sats when small and
   * in bitcoin from the SDK's threshold on. A reader who picked sats gets sats
   * at any size. Null for a number that is no amount, which the formatters
   * refuse with an error.
   */
  amountParts(sats: number, mode: 'btc' | 'sats' | 'fiat' | null): SatAmountParts | null {
    if (!isSatAmount(sats)) { return null; }
    return mode === 'sats' ? { amount: formatSats(sats), unit: 'sats' } : satAmountParts(sats);
  }

  /**
   * HACK -- Ordpool: the fiat half of an amount, at the rate mempool's own rows
   * use: the block's price where one is given, else the live rate. Null without
   * a rate, then the amount stands alone.
   */
  fiatHalf(sats: number, live: FiatRate | null, currency: string | null): string | null {
    return fiatOf(this.blockConversion ? blockRate(this.blockConversion, currency ?? 'USD') : live, sats);
  }

  getTooltipLeftPosition(): string {
    // HACK -- Ordpool: computeTooltipPosition keeps the panel inside narrow
    // viewports too; upstream: window.innerWidth < 392 ? '-50px' : ...
    return this.tooltipPosition.x + 'px';
  }
}
