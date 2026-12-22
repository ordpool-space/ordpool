import { ChangeDetectorRef } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { CoinbasePlaceholderService } from '@components/_ordpool/block-layout/coinbase-placeholder.service';
import { COINBASE_PLACEHOLDER_TXID, coinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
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
  const graph = { clear: jest.fn(), setup: jest.fn(), setOrderHint: jest.fn(), deferredUpdate: jest.fn(), update: jest.fn(), replace: jest.fn(), enter: jest.fn() };
  const placeholder$ = new BehaviorSubject<TransactionStripped | null>(null);
  TestBed.configureTestingModule({ providers: [{ provide: CoinbasePlaceholderService, useValue: { placeholder$: () => placeholder$ } }] });
  const cmp = TestBed.runInInjectionContext(() =>
    new MempoolBlockOverviewComponent(state as unknown as StateService, { startTrackMempoolBlock: () => false } as unknown as WebsocketService, {} as Router, {} as ChangeDetectorRef));
  cmp.blockGraph = graph as unknown as BlockOverviewGraphComponent;
  cmp.index = 0;
  cmp.blockIndex = 0;
  cmp.lastBlockHeight = 1;
  cmp.ngAfterViewInit();
  return { updates, graph, cmp, placeholder$ };
}

describe('MempoolBlockOverviewComponent template order', () => {
  it('hands the live state\'s order to the drawing before the update', () => {
    const { updates, graph } = setUp(0);
    updates.next({ block: 0, added: [tx('x')], removed: [], changed: [], ordpoolOrder: [2, 1, 0, 2] });
    expect(graph.setOrderHint).toHaveBeenCalledWith([COINBASE_PLACEHOLDER_TXID, 'x', 'a', 'b']);
    expect(graph.setOrderHint.mock.invocationCallOrder[0]).toBeLessThan(graph.deferredUpdate.mock.invocationCallOrder[0]);
  });

  it('gives no order from the state of another block', () => {
    const { updates, graph } = setUp(1);
    updates.next({ block: 0, added: [tx('x')], removed: [], changed: [] });
    expect(graph.setOrderHint).not.toHaveBeenCalled();
  });

  it('puts the coinbase placeholder in front of a new block and keeps it out of the removals', () => {
    const { updates, graph, cmp, placeholder$ } = setUp(0);
    cmp.ngOnChanges({ index: { currentValue: 0, previousValue: undefined } });
    const ph = coinbasePlaceholder(300, 900_000, 1_000_000);
    placeholder$.next(ph);
    cmp.firstLoad = true;
    updates.next({ block: 0, transactions: [tx('a'), tx('b')] });
    expect(graph.replace.mock.calls[0][0].map((t: TransactionStripped) => t.txid)).toEqual([COINBASE_PLACEHOLDER_TXID, 'a', 'b']);
  });

  it('replaces the drawn placeholder when its size changes', () => {
    const { graph, cmp, placeholder$ } = setUp(0);
    (graph as unknown as { scene: unknown }).scene = { txs: { [COINBASE_PLACEHOLDER_TXID]: {}, a: {} } };
    cmp.ngOnChanges({ index: { currentValue: 0, previousValue: undefined } });
    // still unknown: a drawn placeholder goes
    expect(graph.update).toHaveBeenCalledWith([], [COINBASE_PLACEHOLDER_TXID], [], 'left');
    graph.update.mockClear();
    const next = coinbasePlaceholder(400, 900_000, 0);
    placeholder$.next(next);
    expect(graph.update).toHaveBeenNthCalledWith(1, [], [COINBASE_PLACEHOLDER_TXID], [], 'left');
    expect(graph.update).toHaveBeenNthCalledWith(2, [next], [], [], 'left');
  });
});
