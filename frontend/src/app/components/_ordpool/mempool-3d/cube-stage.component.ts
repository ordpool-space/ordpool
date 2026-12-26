import { ChangeDetectionStrategy, Component, EventEmitter, HostBinding, Input, Output } from '@angular/core';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import { Price } from '@app/services/price.service';
import { BlockLayoutKind } from '@components/_ordpool/block-layout/block-layout';
import { CubeHover } from './mempool-3d.component';
import { CubeFilter } from './mempool-cube-layout';

/**
 * A block as a cube field, with everything a reader uses around it: the
 * transaction tooltip under the pointer and, docked, during the walk, and the
 * box that fills the screen. The one place that puts these together: every page
 * with the 3D view shows this component, so they all behave the same.
 */
@Component({
  selector: 'app-cube-stage',
  template: `
    <div #box class="stage" [class.fills-screen]="screen.on" [class.pinned]="screen.byHand" data-testid="cube-stage">
      <app-mempool-3d
        [transactions]="transactions"
        [blockHeight]="blockHeight"
        [blockVSize]="blockVSize"
        [filter]="filter"
        [layout]="layout"
        [loadTransaction]="loadTransaction"
        [fullscreenElement]="box"
        [walkTooltip]="walkTooltip"
        (fullscreenChange)="screen = $event"
        (panelShown)="panelShown = $event"
        (txHover)="hover = $event; txHover.emit($event)"
        (txClick)="txClick.emit($event)"
        (unsupported)="failed.emit()"
        (loadFailed)="failed.emit()"
        (contextLost)="failed.emit()"
        data-testid="mempool-3d"></app-mempool-3d>
      <app-block-overview-tooltip
        [tx]="hover?.tx"
        [cursorPosition]="hover?.position"
        [clickable]="!!hover?.pinned"
        [auditEnabled]="auditEnabled"
        [blockConversion]="blockConversion"
        [filterFlags]="filter.flags"
        [filterMode]="filter.mode"
        [blockHeight]="blockHeight"
        [relativeTime]="relativeTime"
      ></app-block-overview-tooltip>
      <ng-template #walkTooltip let-tx>
        <app-block-overview-tooltip
          [docked]="true"
          [tx]="tx"
          [auditEnabled]="auditEnabled"
          [blockConversion]="blockConversion"
          [filterFlags]="filter.flags"
          [filterMode]="filter.mode"
          [blockHeight]="blockHeight"
          [relativeTime]="relativeTime"
        ></app-block-overview-tooltip>
      </ng-template>
    </div>`,
  styleUrls: ['./cube-stage.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class CubeStageComponent {
  @Input() transactions: readonly TransactionStripped[] | null = null;
  /** The block's height, null for a block not yet mined. */
  @Input() blockHeight: number | null = null;
  @Input({ required: true }) blockVSize!: number;
  @Input({ required: true }) filter!: CubeFilter;
  @Input() layout: BlockLayoutKind | null = null;
  /** Loads a transaction in full for the cubes' faces; null for the backend's. */
  @Input() loadTransaction: ((txid: string) => Promise<Transaction>) | null = null;
  // What the tooltip tells of a mined block.
  @Input() auditEnabled = false;
  @Input() blockConversion: Price;
  @Input() relativeTime?: number;

  @Output() txHover = new EventEmitter<CubeHover | null>();
  /** A transaction was chosen; `keyModifier` asks for a new tab. */
  @Output() txClick = new EventEmitter<{ tx: TransactionStripped; keyModifier: boolean }>();
  /** 3D cannot run here (no WebGL, the chunk did not load, the GPU took the context): the owner shows another view. */
  @Output() failed = new EventEmitter<void>();

  hover: CubeHover | null = null;
  screen = { on: false, byHand: false };
  panelShown = false;

  /**
   * Above the page while it covers some of it: pinned by hand over the site's
   * header, during a walk over what follows below the stage (the footer, or
   * Bootstrap's pagination, which is raised up to 3).
   */
  @HostBinding('style.zIndex') get stacking(): number | null {
    if (this.screen.byHand) return 1080;
    return this.panelShown ? 4 : null;
  }
}
