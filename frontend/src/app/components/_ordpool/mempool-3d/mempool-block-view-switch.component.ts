import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { StateService } from '@app/services/state.service';
import { WebsocketService } from '@app/services/websocket.service';
import { detectWebGL2, initialMempoolView, MempoolView, storedMempoolView, storeMempoolView } from './mempool-view-preference';

/**
 * The next block's drawing with a switch between the 3D cube field and the
 * classic flat drawing. 3D is the default where the device can draw it; a
 * reader's own choice is remembered. When 3D cannot start (no WebGL, the
 * chunk did not load, the GPU dropped the context) the classic drawing takes
 * over for this visit.
 *
 * The classic view is the upstream component, unchanged. For 3D this
 * component tracks the projected block itself and hands its transactions to
 * the cube field.
 */
@Component({
  selector: 'app-mempool-block-view-switch',
  template: `
    <div class="view-switch" role="group" aria-label="Block view" i18n-aria-label="mempool-block.view-switch">
      <button type="button" class="btn btn-sm" [class.active]="view === '3d'" [attr.aria-pressed]="view === '3d'"
        (click)="choose('3d')" [disabled]="!canDraw3d" data-testid="mempool-view-3d" i18n="mempool-block.view-3d">3D</button>
      <button type="button" class="btn btn-sm" [class.active]="view === 'classic'" [attr.aria-pressed]="view === 'classic'"
        (click)="choose('classic')" data-testid="mempool-view-classic" i18n="mempool-block.view-classic">Classic</button>
    </div>
    @if (view === '3d') {
      <app-mempool-3d
        [transactions]="transactions"
        [blockVSize]="stateService.blockVSize"
        (unsupported)="fallBack()"
        (loadFailed)="fallBack()"
        (contextLost)="fallBack()"
        data-testid="mempool-3d"></app-mempool-3d>
    } @else {
      <app-mempool-block-overview [index]="index" (txPreviewEvent)="txPreviewEvent.emit($event)" [showFilters]="showFilters"></app-mempool-block-overview>
    }
  `,
  styles: [`
    :host { display: block; }
    /* A row of its own: the classic drawing puts its filter chips at the
       top, and a switch laid over them would cover the last chips. */
    .view-switch { display: flex; justify-content: flex-end; margin-bottom: 8px; }
    .view-switch .btn { background: var(--panel-bg); border: 1px solid var(--panel-border); color: #fff; }
    .view-switch .btn.active { background: var(--primary); border-color: var(--primary); color: #000; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class MempoolBlockViewSwitchComponent implements OnInit, OnChanges, OnDestroy {
  stateService = inject(StateService);
  private websocketService = inject(WebsocketService);
  private cd = inject(ChangeDetectorRef);

  @Input() index = 0;
  @Input() showFilters = false;
  @Output() txPreviewEvent = new EventEmitter<TransactionStripped | void>();

  readonly canDraw3d = this.stateService.isBrowser && detectWebGL2();
  view: MempoolView = initialMempoolView(storedMempoolView(this.storage()), this.canDraw3d);
  transactions: TransactionStripped[] | null = null;

  private sub: Subscription | null = null;

  ngOnInit(): void {
    this.sub = this.stateService.liveMempoolBlockTransactions$.subscribe((state) => {
      if (state?.block !== this.index) return;
      this.transactions = Object.values(state.transactions);
      this.cd.markForCheck();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['index']) {
      this.transactions = null;
      this.track();
    }
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.websocketService.stopTrackMempoolBlock();
  }

  choose(view: MempoolView): void {
    if (view === this.view) return;
    storeMempoolView(this.storage(), view);
    this.view = view;
    // After the classic view is gone: its teardown schedules the end of the
    // tracking, and asking again afterwards is what keeps it running.
    if (view === '3d') setTimeout(() => this.track());
  }

  /** 3D could not run here; the classic drawing takes over for this visit. */
  fallBack(): void {
    this.view = 'classic';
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
        this.transactions = Object.values(state.transactions);
      }
    }
  }

  private storage(): Storage | null {
    try {
      return this.stateService.isBrowser ? window.localStorage : null;
    } catch {
      return null;
    }
  }
}
