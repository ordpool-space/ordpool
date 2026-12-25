import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges } from '@angular/core';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { StateService } from '@app/services/state.service';
import { WebsocketService } from '@app/services/websocket.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { ActiveFilter, toFlags } from '@app/shared/filters.utils';
import { CubeHover } from './mempool-3d.component';
import { CubeFilter, NO_FILTER } from './mempool-cube-layout';
import { StorageService } from '@app/services/storage.service';
import { BlockLayoutService } from '@components/_ordpool/block-layout/block-layout.service';
import { withCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
import { CoinbasePlaceholderService } from '@components/_ordpool/block-layout/coinbase-placeholder.service';
import { SegmentedOption } from '@components/_ordpool/segmented-switch/segmented-switch.component';
import { detectWebGL2, initialMempoolView, MEMPOOL_VIEW_PREFERENCE, MempoolView } from './mempool-view-preference';

/**
 * The next block's drawing with a switch between the 3D cube field and the
 * classic flat drawing. 3D is the default where the device can draw it; a
 * reader's own choice is remembered. When 3D cannot start (no WebGL, the
 * chunk did not load, the GPU dropped the context) the classic drawing takes
 * over for this visit.
 *
 * The filter chips sit above both views and drive both: one choice of chips
 * colours the cubes and the classic squares alike. Hovering a cube shows the
 * classic tooltip, clicking it opens the transaction, as in the classic view.
 *
 * The classic view is the upstream component, given the filter from here.
 * For 3D this component tracks the projected block itself.
 */
@Component({
  selector: 'app-mempool-block-view-switch',
  template: `
    <div class="view-row">
      <app-block-layout-switch></app-block-layout-switch>
      <app-segmented-switch [options]="viewOptions" [value]="view" (valueChange)="choose($event)"
        ariaLabel="Block view" i18n-ariaLabel="mempool-block.view-switch"></app-segmented-switch>
    </div>
    @if (showFilters && filtersAvailable) {
      <app-block-filters [excludeFilters]="['nonstandard']" [cssWidth]="cssWidth" (onFilterChanged)="onFilterChanged($event)"
        data-testid="mempool-filters"></app-block-filters>
    }
    @if (view === '3d') {
      <app-mempool-3d
        [transactions]="transactions"
        [blockVSize]="stateService.blockVSize"
        [filter]="activeFilter"
        [layout]="blockLayout.layout$ | async"
        [walkTooltip]="walkTooltip"
        (txHover)="hover = $event"
        (txClick)="openTx($event)"
        (unsupported)="fallBack()"
        (loadFailed)="fallBack()"
        (contextLost)="fallBack()"
        data-testid="mempool-3d"></app-mempool-3d>
      <ng-template #walkTooltip let-tx>
        <app-block-overview-tooltip [docked]="true" [tx]="tx" [filterFlags]="activeFilter.flags" [filterMode]="activeFilter.mode"></app-block-overview-tooltip>
      </ng-template>
      <app-block-overview-tooltip
        [tx]="hover?.tx"
        [cursorPosition]="hover?.position"
        [clickable]="!!hover?.pinned"
        [filterFlags]="activeFilter.flags"
        [filterMode]="activeFilter.mode"
      ></app-block-overview-tooltip>
    } @else {
      <app-mempool-block-overview [index]="index" (txPreviewEvent)="txPreviewEvent.emit($event)" [showFilters]="false"
        [filterFlags]="activeFilter.flags" [filterMode]="activeFilter.mode"></app-mempool-block-overview>
    }
  `,
  styles: [`
    :host { display: block; }
    /* A row of its own, above the chips: the layout on the left, the view on the right. */
    .view-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px 16px; margin-bottom: 12px; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class MempoolBlockViewSwitchComponent implements OnInit, OnChanges, OnDestroy {
  stateService = inject(StateService);
  private websocketService = inject(WebsocketService);
  private router = inject(Router);
  private cd = inject(ChangeDetectorRef);
  private el: ElementRef<HTMLElement> = inject(ElementRef);
  private storageService = inject(StorageService);
  readonly blockLayout = inject(BlockLayoutService);

  @Input() index = 0;
  @Input() showFilters = false;
  @Output() txPreviewEvent = new EventEmitter<TransactionStripped | void>();

  readonly canDraw3d = this.stateService.isBrowser && detectWebGL2();
  readonly viewOptions: SegmentedOption<MempoolView>[] = [
    { value: '3d', label: $localize`:@@mempool-block.view-3d:3D`, testId: 'mempool-view-3d', disabled: !this.canDraw3d },
    { value: 'classic', label: $localize`:@@mempool-block.view-classic:Classic`, testId: 'mempool-view-classic' },
  ];
  view: MempoolView = initialMempoolView(MEMPOOL_VIEW_PREFERENCE.read(this.storageService), this.canDraw3d);
  transactions: TransactionStripped[] | null = null;
  /** The projected block as the backend sends it, without the placeholder. */
  private received: TransactionStripped[] | null = null;
  private placeholder: TransactionStripped | null = null;
  private placeholderSub: Subscription | null = null;
  private readonly placeholders = inject(CoinbasePlaceholderService);
  /** Whether any transaction carries a flag: without one the chips have nothing to filter, as in the classic view. */
  filtersAvailable = false;
  /** The chips' choice; only applied while there is something to filter. */
  private chips: CubeFilter = NO_FILTER;
  hover: CubeHover | null = null;
  /** The chips lay themselves out by the width they have. */
  cssWidth = 800;

  private sub: Subscription | null = null;
  private resize: ResizeObserver | null = null;

  /** The filter both views colour by. */
  get activeFilter(): CubeFilter {
    return this.filtersAvailable ? this.chips : NO_FILTER;
  }

  ngOnInit(): void {
    this.sub = this.stateService.liveMempoolBlockTransactions$.subscribe((state) => {
      if (state?.block !== this.index) return;
      this.setTransactions(Object.values(state.transactions));
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(([entry]) => {
        const w = Math.round(entry.contentRect.width);
        if (w > 0 && w !== this.cssWidth) {
          this.cssWidth = w;
          this.cd.markForCheck();
        }
      });
      this.resize.observe(this.el.nativeElement);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['index']) {
      this.received = null;
      this.placeholder = null;
      this.placeholderSub?.unsubscribe();
      this.placeholderSub = this.placeholders.placeholder$(this.index).subscribe((next) => {
        this.placeholder = next;
        if (this.received) this.setTransactions(this.received);
      });
      this.transactions = null;
      this.filtersAvailable = false;
      this.hover = null;
      this.track();
    }
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.placeholderSub?.unsubscribe();
    this.resize?.disconnect();
    this.websocketService.stopTrackMempoolBlock();
  }

  choose(view: MempoolView): void {
    if (view === this.view) return;
    MEMPOOL_VIEW_PREFERENCE.write(this.storageService, view);
    this.view = view;
    this.hover = null;
    // After the classic view is gone: its teardown schedules the end of the
    // tracking, and asking again afterwards is what keeps it running.
    if (view === '3d') setTimeout(() => this.track());
  }

  /** 3D could not run here; the classic drawing takes over for this visit. */
  fallBack(): void {
    this.view = 'classic';
    this.hover = null;
    this.cd.markForCheck();
  }

  /**
   * The chips changed. They report while this view is being checked (on
   * their first render, from the stored choice), so the new filter is taken
   * on the next turn rather than in the middle of the check.
   */
  onFilterChanged(active: ActiveFilter | null): void {
    const next: CubeFilter = active ? { flags: toFlags(active.filters), mode: active.mode } : NO_FILTER;
    queueMicrotask(() => {
      if (next.flags === this.chips.flags && next.mode === this.chips.mode) return;
      this.chips = next;
      this.cd.markForCheck();
    });
  }

  /** A click on a cube: the transaction's page, or a new tab with a modifier key. */
  openTx(event: { tx: TransactionStripped; keyModifier: boolean }): void {
    const url = new RelativeUrlPipe(this.stateService).transform(`/tx/${event.tx.txid}`);
    if (event.keyModifier) {
      window.open(url, '_blank');
    } else {
      this.router.navigate([url]);
    }
  }

  /** The projected block's transactions with the coinbase placeholder in front, when its size is known. */
  private setTransactions(txs: TransactionStripped[]): void {
    this.received = txs;
    this.transactions = withCoinbasePlaceholder(txs, this.placeholder);
    this.filtersAvailable = txs.some((tx) => !!tx.flags && tx.flags !== '0');
    this.cd.markForCheck();
  }

  /**
   * Asks the backend for the projected block. When it is tracked already
   * (the classic view asked, or a revisit), the last state is still here.
   */
  private track(): void {
    if (!this.websocketService.startTrackMempoolBlock(this.index)) {
      const state = this.stateService.mempoolBlockState;
      if (state && state.block === this.index) {
        this.setTransactions(Object.values(state.transactions));
      }
    }
  }
}
