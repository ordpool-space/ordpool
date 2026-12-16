import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { StateService } from '@app/services/state.service';
import { TransactionStripped } from '@interfaces/node-api.interface';

// The live projected block in StateService: a delta's template order puts
// the transactions in the order the template selected them.
const tx = (txid: string): TransactionStripped => ({ txid, fee: 100, vsize: 100, value: 0 });

function setUp() {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const state = TestBed.inject(StateService);
  const seen: string[][] = [];
  state.liveMempoolBlockTransactions$.subscribe((s) => seen.push(Object.keys(s.transactions)));
  state.mempoolBlockUpdate$.next({ block: 0, transactions: [tx('a'), tx('b'), tx('c'), tx('d')] });
  return { state, seen };
}

describe('StateService projected block in template order', () => {
  it('orders the block by the delta\'s runs', () => {
    const { state, seen } = setUp();
    // reference after the delta: a b c (d removed), x y (added)
    state.mempoolBlockUpdate$.next({ block: 0, added: [tx('x'), tx('y')], removed: ['d'], changed: [], ordpoolOrder: [3, 1, 0, 1, 2, 1, 1, 1, 4, 1] });
    expect(seen[seen.length - 1]).toEqual(['x', 'a', 'c', 'b', 'y']);
    expect(Object.keys(state.mempoolBlockState.transactions)).toEqual(['x', 'a', 'c', 'b', 'y']);
    // the next delta builds on that order
    state.mempoolBlockUpdate$.next({ block: 0, added: [tx('z')], removed: ['a'], changed: [], ordpoolOrder: [4, 1, 0, 4] }); // reference: x c b y, z
    expect(seen[seen.length - 1]).toEqual(['z', 'x', 'c', 'b', 'y']);
  });

  it('keeps the reference order without runs, or with runs that do not fit', () => {
    const { state, seen } = setUp();
    state.mempoolBlockUpdate$.next({ block: 0, added: [tx('x')], removed: ['d'], changed: [] });
    expect(seen[seen.length - 1]).toEqual(['a', 'b', 'c', 'x']);
    state.mempoolBlockUpdate$.next({ block: 0, added: [], removed: [], changed: [], ordpoolOrder: [0, 9] });
    expect(seen[seen.length - 1]).toEqual(['a', 'b', 'c', 'x']);
  });
});
