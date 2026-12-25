import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, NgZone } from '@angular/core';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import { SharedModule } from '@app/shared/shared.module';
import { Mempool3dComponent } from './mempool-3d.component';
import { CubeFilter, NO_FILTER } from './mempool-cube-layout';
import { BlockLayoutKind } from '@components/_ordpool/block-layout/block-layout';

type Fixture = { transactions: TransactionStripped[] };

/**
 * Playwright E2E mount point for the mempool cube field.
 *
 * No websocket, no backend: the spec sets
 * `window.__mempool3dFixture = { transactions }` via `addInitScript` before
 * navigation, and hands later sets in through `window.__mempool3dPush(txs)`,
 * the way a projected-block update arrives. `window.__mempool3dFilter(flags,
 * mode)` sets the filter as the chips would, `window.__mempool3dLayout(a)`
 * the layout as the setting would, and every hover and click the field
 * reports is appended to `window.__mempool3dEvents`. A cube near the
 * camera asks for its transaction in full: `window.__mempool3dFullTxs`
 * (txid to Esplora JSON) answers it when the spec set one, else a transaction
 * with the summary's one output stands in, as made up as the summary itself.
 * The fixture starts in fee
 * order, so a set given in any order lays out the same.
 *
 * Registered only when environment.testHooks === true; the production route
 * table does not reference it.
 */
@Component({
  selector: 'app-mempool-3d-e2e',
  template: `
    <span data-testid="e2e-tx-count">{{ transactions?.length ?? 0 }}</span>
    <div #host class="e2e-host" [class.fills-screen]="screen.on" [class.pinned]="screen.byHand" data-testid="mempool-3d-e2e-host">
      @if (transactions) {
        <app-mempool-3d [transactions]="transactions" [loadTransaction]="loadTransaction" [filter]="filter" [layout]="layout" [fullscreenElement]="host" (fullscreenChange)="screen = $event" [walkTooltip]="walkTooltip" (txHover)="record('hover', $event)" (txClick)="record('click', $event)"
          data-testid="mempool-3d"></app-mempool-3d>
        <ng-template #walkTooltip let-tx><app-block-overview-tooltip [docked]="true" [tx]="tx"></app-block-overview-tooltip></ng-template>
      } @else {
        <div data-testid="mempool-3d-e2e-missing-fixture">No fixture: set window.__mempool3dFixture before navigation.</div>
      }
    </div>
  `,
  styleUrls: ['./mempool-3d-e2e.component.scss'],
  imports: [Mempool3dComponent, SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class Mempool3dE2EComponent {
  transactions: TransactionStripped[] | null =
    (window as unknown as { __mempool3dFixture?: Fixture }).__mempool3dFixture?.transactions ?? null;

  filter: CubeFilter = NO_FILTER;

  /** The full transaction the field asks for (see the class comment). */
  loadTransaction = async (txid: string): Promise<Transaction> => {
    const full = (window as unknown as { __mempool3dFullTxs?: Record<string, Transaction> }).__mempool3dFullTxs?.[txid];
    if (full) return full;
    const tx = this.transactions?.find((t) => t.txid === txid);
    return {
      txid, version: 2, locktime: 0, size: tx?.vsize ?? 0, weight: (tx?.vsize ?? 0) * 4, fee: tx?.fee ?? 0,
      vin: [], vout: [{ value: tx?.value ?? 0, scriptpubkey: '', scriptpubkey_asm: '', scriptpubkey_type: 'unknown' }],
      status: { confirmed: false },
    } as unknown as Transaction;
  };
  layout: BlockLayoutKind = 'fee';
  screen = { on: false, byHand: false };

  /** Keeps what the field reported, with the txid in place of the transaction. */
  record(kind: 'hover' | 'click', event: { tx: TransactionStripped } | null): void {
    const w = window as unknown as { __mempool3dEvents?: unknown[] };
    (w.__mempool3dEvents ??= []).push({ kind, txid: event?.tx.txid ?? null, ...(event ? { ...event, tx: undefined } : {}) });
  }

  constructor() {
    const zone = inject(NgZone);
    const cd = inject(ChangeDetectorRef);
    (window as unknown as { __mempool3dPush?: (txs: TransactionStripped[]) => void }).__mempool3dPush = (txs) => {
      zone.run(() => {
        this.transactions = txs;
        cd.markForCheck();
      });
    };
    (window as unknown as { __mempool3dFilter?: (flags: string, mode: CubeFilter['mode']) => void }).__mempool3dFilter = (flags, mode) => {
      zone.run(() => {
        this.filter = { flags: BigInt(flags), mode };
        cd.markForCheck();
      });
    };
    (window as unknown as { __mempool3dLayout?: (a: BlockLayoutKind) => void }).__mempool3dLayout = (a) => {
      zone.run(() => {
        this.layout = a;
        cd.markForCheck();
      });
    };
  }
}
