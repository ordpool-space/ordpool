import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { PriceService } from '@app/services/price.service';
import { StateService } from '@app/services/state.service';
import { CubeFaceHosts, FaceWorld } from './cube-face-host';
const genesisCat = require('./fixtures/tx-genesis-cat.json');

/** The rate behind the amounts on a cube: the block's for a mined block, the live one before that. */
describe('the fiat half on a cube', () => {
  const { block_height: HEIGHT, block_time: TIME } = genesisCat.status;
  let height: number | null;
  let env: { BASE_MODULE: string; HISTORICAL_PRICE: boolean };
  let transaction: typeof genesisCat;
  let getBlockPrice$: jest.Mock;
  let currency$: BehaviorSubject<string>;

  function host(): { fiat: (sats: number) => string | null; load: (txid?: string) => Promise<unknown>; changes: () => number; stop: () => void } {
    TestBed.configureTestingModule({ providers: [
      { provide: StateService, useValue: { network: '', env, rateUnits$: of('vb'), fiatCurrency$: currency$, conversions$: of({ time: Math.floor(Date.now() / 1000), USD: 100_000, EUR: 90_000 }) } },
      { provide: ElectrsApiService, useValue: { getTransaction$: () => of(transaction) } },
      { provide: OrdApiService, useValue: {} },
      { provide: PriceService, useValue: { getBlockPrice$ } },
    ] });
    const world: FaceWorld = { summary: () => undefined, height: () => height, color: () => undefined, loadTransaction: null, changed: () => undefined };
    const made = TestBed.inject(CubeFaceHosts).create(world);
    let n = 0;
    const stop = made.watchFiat(() => { n++; });
    return { fiat: (sats) => made.fiat(sats), load: (txid = genesisCat.txid) => made.detail(txid, false), changes: () => n, stop };
  }

  beforeEach(() => {
    height = HEIGHT;
    env = { BASE_MODULE: 'mempool', HISTORICAL_PRICE: true };
    transaction = genesisCat;
    currency$ = new BehaviorSubject('USD');
    getBlockPrice$ = jest.fn(() => of({ price: { USD: 40_000, EUR: -1 }, exchangeRates: { USDEUR: 0.9 } }));
  });

  it('is the live rate for a block not yet mined', () => {
    height = null;
    expect(host().fiat(10_000)).toBe('$10.00');
  });

  it("is the block's own price once one of its transactions is loaded, and nothing before", async () => {
    const h = host();
    expect(h.fiat(10_000)).toBeNull();
    const before = h.changes();
    await h.load();
    expect(getBlockPrice$.mock.calls).toEqual([[TIME, true, 'USD']]);
    expect(h.fiat(10_000)).toBe('$4.00');
    expect(h.changes()).toBe(before + 1);
    await h.load();
    expect(getBlockPrice$).toHaveBeenCalledTimes(1);
  });

  it("is the live rate for a mined block on ordpool.space, as in mempool's rows there, without waiting for a transaction", async () => {
    env = { BASE_MODULE: 'ordpool', HISTORICAL_PRICE: true };
    const h = host();
    expect(h.fiat(10_000)).toBe('$10.00');
    await h.load();
    expect(h.fiat(10_000)).toBe('$10.00');
    expect(getBlockPrice$).not.toHaveBeenCalled();
  });

  it('follows the chosen currency', async () => {
    const h = host();
    await h.load();
    currency$.next('EUR');
    expect(h.fiat(10_000)).toBe('€3.60');
  });

  it("never puts one block's price on another block's cubes", async () => {
    const h = host();
    await h.load();
    height = HEIGHT + 1;
    expect(h.fiat(10_000)).toBeNull();
  });

  it('is absent, not 0, for a block without a price', async () => {
    getBlockPrice$.mockReturnValue(of(undefined));
    const h = host();
    await h.load();
    expect(h.fiat(10_000)).toBeNull();
  });

  it('a price that cannot be loaded leaves the block without one and the live rate alone', async () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    getBlockPrice$.mockReturnValue(throwError(() => new Error('503')));
    const h = host();
    await h.load();
    expect(h.fiat(10_000)).toBeNull();
    height = null;
    expect(h.fiat(10_000)).toBe('$10.00');
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });

  it('appears when the price arrives after the faces were drawn', async () => {
    const answer = new Subject<unknown>();
    getBlockPrice$.mockReturnValue(answer);
    const h = host();
    await h.load();
    expect(h.fiat(10_000)).toBeNull();
    const before = h.changes();
    answer.next({ price: { USD: 40_000 }, exchangeRates: {} });
    expect(h.changes()).toBe(before + 1);
    expect(h.fiat(10_000)).toBe('$4.00');
  });

  it("drops the first block's price when it arrives after the change to another block", async () => {
    const first = new Subject<unknown>();
    const second = new Subject<unknown>();
    getBlockPrice$.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const h = host();
    await h.load();
    height = HEIGHT + 1;
    transaction = { ...genesisCat, status: { ...genesisCat.status, block_height: HEIGHT + 1, block_time: TIME + 600 } };
    first.next({ price: { USD: 40_000 }, exchangeRates: {} });
    expect(h.fiat(10_000)).toBeNull();
    await h.load('b'.repeat(64));
    expect(h.fiat(10_000)).toBeNull();
    first.next({ price: { USD: 41_000 }, exchangeRates: {} });
    expect(h.fiat(10_000)).toBeNull();
    second.next({ price: { USD: 50_000 }, exchangeRates: {} });
    expect(h.fiat(10_000)).toBe('$5.00');
  });

  it('stops when the cubes go', async () => {
    const h = host();
    h.stop();
    const before = h.changes();
    currency$.next('EUR');
    expect(h.changes()).toBe(before);
  });
});
