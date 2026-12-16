import { ChangeDetectorRef } from '@angular/core';
import { Router } from '@angular/router';
import { Subject } from 'rxjs';
import { StateService } from '@app/services/state.service';
import { WebsocketService } from '@app/services/websocket.service';
import { BlockOverviewGraphComponent } from '@components/block-overview-graph/block-overview-graph.component';
import { MempoolBlockOverviewComponent } from '@components/mempool-block-overview/mempool-block-overview.component';
import { MempoolBlockUpdate } from '@interfaces/websocket.interface';
import { TransactionStripped } from '@interfaces/node-api.interface';

// The classic projected-block drawing places by the live state's template
// order: StateService has applied the update (and its order) by the time
// the drawing hears of it.
const tx = (txid: string): TransactionStripped => ({ txid, fee: 100, vsize: 100, value: 0 });

function setUp(stateBlock: number) {
  const updates = new Subject<MempoolBlockUpdate>();
  const state = {
    mempoolBlockUpdate$: updates,
    mempoolBlockState: { block: stateBlock, transactions: { x: tx('x'), a: tx('a'), b: tx('b') } },
    latestBlockHeight: 1,
  };
  const graph = { setOrderHint: jest.fn(), deferredUpdate: jest.fn(), update: jest.fn(), replace: jest.fn(), enter: jest.fn() };
  const cmp = new MempoolBlockOverviewComponent(state as unknown as StateService, {} as WebsocketService, {} as Router, {} as ChangeDetectorRef);
  cmp.blockGraph = graph as unknown as BlockOverviewGraphComponent;
  cmp.index = 0;
  cmp.blockIndex = 0;
  cmp.lastBlockHeight = 1;
  cmp.ngAfterViewInit();
  return { updates, graph };
}

describe('MempoolBlockOverviewComponent template order', () => {
  it('hands the live state\'s order to the drawing before the update', () => {
    const { updates, graph } = setUp(0);
    updates.next({ block: 0, added: [tx('x')], removed: [], changed: [], ordpoolOrder: [2, 1, 0, 2] });
    expect(graph.setOrderHint).toHaveBeenCalledWith(['x', 'a', 'b']);
    expect(graph.setOrderHint.mock.invocationCallOrder[0]).toBeLessThan(graph.deferredUpdate.mock.invocationCallOrder[0]);
  });

  it('gives no order from the state of another block', () => {
    const { updates, graph } = setUp(1);
    updates.next({ block: 0, added: [tx('x')], removed: [], changed: [] });
    expect(graph.setOrderHint).not.toHaveBeenCalled();
  });
});
