import { BehaviorSubject, of, ReplaySubject, Subject, take } from 'rxjs';
import { ApiService } from '../../services/api.service';
import { PriceService } from '../../services/price.service';
import { StateService } from '../../services/state.service';
import { FiatRate, fiatRate$, minedRate$ } from './fiat-available';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const HOUR = 3_600_000;
const seconds = (ms: number): number => Math.floor(ms / 1000);

function setup(network = ''): { conversions$: ReplaySubject<Record<string, number>>; fiatCurrency$: BehaviorSubject<string>; seen: (FiatRate | null)[] } {
  const conversions$ = new ReplaySubject<Record<string, number>>(1);
  const fiatCurrency$ = new BehaviorSubject('USD');
  const seen: (FiatRate | null)[] = [];
  fiatRate$({ conversions$, fiatCurrency$, network } as unknown as StateService).subscribe((r) => seen.push(r));
  return { conversions$, fiatCurrency$, seen };
}

describe('fiatRate$', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
  afterEach(() => jest.useRealTimers());

  it('is the rate of the chosen currency, and follows the choice', () => {
    const { conversions$, fiatCurrency$, seen } = setup();
    conversions$.next({ time: seconds(NOW), USD: 50_000, EUR: 45_000 });
    fiatCurrency$.next('EUR');
    expect(seen).toEqual([{ currency: 'USD', rate: 50_000 }, { currency: 'EUR', rate: 45_000 }]);
  });

  it.each([
    ['the feed knows no price for the currency', { time: seconds(NOW), USD: -1 }],
    ['the currency is missing from the feed', { time: seconds(NOW), EUR: 45_000 }],
    ['the rate has no time', { USD: 50_000 }],
    ['the rate is more than three hours old', { time: seconds(NOW - 3 * HOUR) - 1, USD: 50_000 }],
  ])('is null when %s', (_, conversions) => {
    const { conversions$, seen } = setup();
    conversions$.next(conversions as Record<string, number>);
    expect(seen).toEqual([null]);
  });

  it.each([
    ['exactly three hours old', NOW - 3 * HOUR],
    ['ahead of a clock that runs an hour behind', NOW + HOUR],
  ])('still counts when it is %s', (_, readAt) => {
    const { conversions$, seen } = setup();
    conversions$.next({ time: seconds(readAt), USD: 50_000 });
    expect(seen).toEqual([{ currency: 'USD', rate: 50_000 }]);
  });

  it('turns null on an open page once the rate is more than three hours old, and comes back with a new one', () => {
    const { conversions$, seen } = setup();
    conversions$.next({ time: seconds(NOW), USD: 50_000 });
    jest.advanceTimersByTime(3 * HOUR);
    expect(seen).toEqual([{ currency: 'USD', rate: 50_000 }]);
    jest.advanceTimersByTime(1000);
    expect(seen).toEqual([{ currency: 'USD', rate: 50_000 }, null]);
    conversions$.next({ time: seconds(Date.now()), USD: 51_000 });
    expect(seen[2]).toEqual({ currency: 'USD', rate: 51_000 });
  });

  it.each(['testnet', 'testnet4', 'signet'])('is null on %s, whose coins are worth nothing', (network) => {
    const { conversions$, seen } = setup(network);
    conversions$.next({ time: seconds(NOW), USD: 50_000 });
    expect(seen).toEqual([null]);
  });

  it('is there on regtest, so its tests prove the code mainnet runs', () => {
    const { conversions$, seen } = setup('regtest');
    conversions$.next({ time: seconds(NOW), USD: 50_000 });
    expect(seen).toEqual([{ currency: 'USD', rate: 50_000 }]);
  });
});

/** With mempool's own PriceService, because it decides whether a block has a price at all. */
describe('minedRate$', () => {
  const BLOCK_TIME = 1_766_000_000;
  function seen(module: string, prices: object[]): { rates: (FiatRate | null)[]; asked: jest.Mock } {
    const asked = jest.fn(() => of({ prices, exchangeRates: { USDEUR: 0.94 } }));
    const state = {
      env: { BASE_MODULE: module, HISTORICAL_PRICE: true }, network: '', networkChanged$: new Subject(),
      fiatCurrency$: of('USD'), conversions$: of({ time: seconds(Date.now()), USD: 50_000 }),
    } as unknown as StateService;
    const rates: (FiatRate | null)[] = [];
    minedRate$(state, new PriceService({ getHistoricalPrice$: asked } as unknown as ApiService, state), BLOCK_TIME).pipe(take(1)).subscribe((r) => rates.push(r));
    return { rates, asked };
  }

  it("is the live rate on ordpool.space, where mempool's rows show that one", () => {
    const { rates, asked } = seen('ordpool', [{ USD: 86_210 }]);
    expect(rates).toEqual([{ currency: 'USD', rate: 50_000 }]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("is the block's price where mempool's rows show that one", () => {
    const { rates, asked } = seen('mempool', [{ USD: 86_210 }]);
    expect(rates).toEqual([{ currency: 'USD', rate: 86_210 }]);
    expect(asked).toHaveBeenCalledWith(BLOCK_TIME, 'USD');
  });

  it.each([['no price', []], ['a price of 0', [{ USD: 0 }]]])('is null for a block with %s', (_, prices) => {
    expect(seen('mempool', prices).rates).toEqual([null]);
  });
});
