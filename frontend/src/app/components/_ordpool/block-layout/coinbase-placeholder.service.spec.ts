import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { StateService } from '@app/services/state.service';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { CoinbasePlaceholderService } from './coinbase-placeholder.service';
import { COINBASE_PLACEHOLDER_TXID } from './coinbase-placeholder';

function setUp(opts: { weight?: number; fail?: boolean; tip?: number } = {}) {
  const blocks$ = new BehaviorSubject([{ id: 'hash-1', height: opts.tip ?? 980_400 }]);
  const mempoolBlocks$ = new BehaviorSubject([{ totalFees: 1_000 }, { totalFees: 2_000 }]);
  const electrs = {
    getBlockTxId$: jest.fn(() => of('coinbase-txid')),
    getTransaction$: jest.fn(() => opts.fail ? throwError(() => new Error('down')) : of({ weight: opts.weight ?? 1_001 })),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: StateService, useValue: { blocks$, mempoolBlocks$ } },
      { provide: ElectrsApiService, useValue: electrs },
    ],
  });
  return { service: TestBed.inject(CoinbasePlaceholderService), blocks$, mempoolBlocks$, electrs };
}

const last = (index: number, service: CoinbasePlaceholderService) => {
  let seen: TransactionStripped | null | undefined;
  service.placeholder$(index).subscribe((p) => seen = p);
  return seen;
};

describe('CoinbasePlaceholderService', () => {
  it('sizes the placeholder by the latest coinbase, read from its block', () => {
    const { service, electrs } = setUp({ weight: 1_001 });
    const ph = last(0, service);
    expect(electrs.getBlockTxId$).toHaveBeenCalledWith('hash-1', 0);
    expect(electrs.getTransaction$).toHaveBeenCalledWith('coinbase-txid');
    // vsize is weight / 4, rounded up
    expect(ph).toEqual({ txid: COINBASE_PLACEHOLDER_TXID, fee: 0, vsize: 251, value: 312_500_000 + 1_000, rate: 0 });
  });

  it('values each projected block at its own height and fees', () => {
    expect(last(1, setUp().service)?.value).toBe(312_500_000 + 2_000);
  });

  it('values the next block at the height after the tip, across a halving', () => {
    // tip 1,049,999: the next block, 1,050,000, is the first of the fifth halving
    expect(last(0, setUp({ tip: 1_049_999 }).service)?.value).toBe(156_250_000 + 1_000);
  });

  it('gives no placeholder when the coinbase cannot be read', () => {
    expect(last(0, setUp({ fail: true }).service)).toBeNull();
  });

  it('gives no placeholder for a block that is not projected', () => {
    expect(last(5, setUp().service)).toBeNull();
  });

  it('reads the coinbase again for a new block', () => {
    const { service, blocks$, electrs } = setUp();
    last(0, service);
    blocks$.next([{ id: 'hash-2', height: 980_401 }]);
    expect(electrs.getBlockTxId$).toHaveBeenLastCalledWith('hash-2', 0);
  });
});
