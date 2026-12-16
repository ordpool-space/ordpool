import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, NgZone } from '@angular/core';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Mempool3dComponent } from './mempool-3d.component';
import { CubeFilter, NO_FILTER } from './mempool-cube-layout';
import { BlockArrangement } from '@components/_ordpool/block-layout/block-arrangement';

type Fixture = { transactions: TransactionStripped[] };

/**
 * Playwright E2E mount point for the mempool cube field.
 *
 * No websocket, no backend: the spec sets
 * `window.__mempool3dFixture = { transactions }` via `addInitScript` before
 * navigation, and hands later sets in through `window.__mempool3dPush(txs)`,
 * the way a projected-block update arrives. `window.__mempool3dFilter(flags,
 * mode)` sets the filter as the chips would, `window.__mempool3dArrangement(a)`
 * the arrangement as the setting would, and every hover and click the field
 * reports is appended to `window.__mempool3dEvents`. The fixture starts in fee
 * order, so a set given in any order lays out the same.
 *
 * Registered only when environment.testHooks === true; the production route
 * table does not reference it.
 */
@Component({
  selector: 'app-mempool-3d-e2e',
  template: `
    <span data-testid="e2e-tx-count">{{ transactions?.length ?? 0 }}</span>
    <div class="e2e-host" data-testid="mempool-3d-e2e-host">
      @if (transactions) {
        <app-mempool-3d [transactions]="transactions" [filter]="filter" [arrangement]="arrangement" (txHover)="record('hover', $event)" (txClick)="record('click', $event)"
          data-testid="mempool-3d"></app-mempool-3d>
      } @else {
        <div data-testid="mempool-3d-e2e-missing-fixture">No fixture: set window.__mempool3dFixture before navigation.</div>
      }
    </div>
  `,
  styles: [`
    .e2e-host { display: block; width: 600px; max-width: 100vw; }
  `],
  imports: [Mempool3dComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class Mempool3dE2EComponent {
  transactions: TransactionStripped[] | null =
    (window as unknown as { __mempool3dFixture?: Fixture }).__mempool3dFixture?.transactions ?? null;

  filter: CubeFilter = NO_FILTER;
  arrangement: BlockArrangement = 'fee';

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
    (window as unknown as { __mempool3dArrangement?: (a: BlockArrangement) => void }).__mempool3dArrangement = (a) => {
      zone.run(() => {
        this.arrangement = a;
        cd.markForCheck();
      });
    };
  }
}
