import { ChangeDetectionStrategy, Component } from '@angular/core';
import { GraphsModule } from '@app/graphs/graphs.module';
import { BlockLayoutSwitchComponent } from '@components/_ordpool/block-layout/block-layout-switch.component';
import { TransactionStripped } from '@interfaces/node-api.interface';

type Fixture = { transactions: TransactionStripped[] };

/**
 * Playwright E2E mount for the "Block order" help link ("?") sitting below the
 * fee distribution graph, as the mempool-block page stacks them at phone width.
 *
 * No websocket, no backend: the spec sets `window.__feeGraphFixture =
 * { transactions }` via `addInitScript` before navigation, and the real graph
 * renders from it. The graph box reserves the height the real column gives it
 * and lets a taller drawing overflow, so a graph drawn past its box (the
 * echarts 400 default, before the init height) lands on the "?" beneath it and
 * swallows the tap. With the graph bounded to its box the "?" stays reachable.
 *
 * Registered only when environment.testHooks === true; the production route
 * table does not reference it.
 */
@Component({
  selector: 'app-block-layout-tap-e2e',
  standalone: true,
  imports: [GraphsModule, BlockLayoutSwitchComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="graph-box" data-testid="graph-box">
      @if (transactions) {
        <app-fee-distribution-graph [transactions]="transactions" [feeRange]="[]" [vsize]="1000000"></app-fee-distribution-graph>
      } @else {
        <div data-testid="block-layout-tap-missing-fixture">No fixture: set window.__feeGraphFixture before navigation.</div>
      }
    </div>
    <div class="switch-row">
      <app-block-layout-switch></app-block-layout-switch>
    </div>
  `,
  styles: [`
    /* The real mempool-block column reserves ~265px for the graph and lets a
       taller SVG overflow onto the row below. Reproduce that box so a graph
       drawn taller than its height lands on the "?" link beneath it, exactly as
       on /mempool-block at phone width. */
    .graph-box { height: 265px; overflow: visible; }
    .switch-row { margin-top: 40px; }
  `],
})
export class BlockLayoutTapE2EComponent {
  transactions: TransactionStripped[] | null =
    (window as unknown as { __feeGraphFixture?: Fixture }).__feeGraphFixture?.transactions ?? null;
}
