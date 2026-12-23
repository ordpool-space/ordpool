import { BehaviorSubject, ReplaySubject } from 'rxjs';
import { StateService } from '../../services/state.service';
import { FiatRate, fiatRate$ } from './fiat-available';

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
