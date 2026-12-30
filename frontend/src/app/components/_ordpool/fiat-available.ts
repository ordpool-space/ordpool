import { Observable, catchError, combineLatest, concat, map, of, switchMap, timer } from 'rxjs';
import { currentRate } from 'ordpool-sdk';
import type { Price, PriceService } from '../../services/price.service';
import { StateService } from '../../services/state.service';

/** The live rate of the selected fiat currency, per bitcoin. */
export interface FiatRate {
  currency: string;
  rate: number;
}

/** The public test networks: their coins are worth nothing. Regtest is not among them, so its tests run mainnet's code. */
const WORTHLESS_NETWORKS = ['testnet', 'testnet4', 'signet'];

/**
 * The live rate for the selected fiat currency from mempool's websocket feed,
 * or null while there is none: on a test network, or when the SDK's
 * `currentRate` finds none to trust (no price, no time on it, too old). An open
 * page loses the rate the moment it gets too old. An amount without a rate
 * stands alone; `app-fiat` would render 0.
 */
export function fiatRate$(state: StateService): Observable<FiatRate | null> {
  return combineLatest([state.conversions$, state.fiatCurrency$]).pipe(
    switchMap(([conversions, currency]) => {
      const now = Date.now();
      const current = WORTHLESS_NETWORKS.includes(state.network) ? null : currentRate(conversions, currency, now);
      if (!current) return of(null);
      return concat(of({ currency, rate: current.rate }), timer(current.countsUntil - now + 1).pipe(map(() => null)));
    }),
  );
}

/**
 * The rate mempool shows a confirmed amount at: its block's price in the
 * currency, else the dollar price times the exchange rate, as `app-fiat` reads
 * it. Null without one (the block is older than bitcoin's first price, or the
 * feed does not know the currency).
 */
export function blockRate(block: Price, currency: string): FiatRate | null {
  const rate = block.price[currency] > -1 ? block.price[currency] : block.price.USD * block.exchangeRates['USD' + currency];
  return rate > 0 ? { currency, rate } : null;
}

/**
 * Whether this site asks for the price a block had. mempool does so only as its
 * own module (`PriceService.getBlockPrice$`); everywhere else, ordpool.space
 * included, its rows show a confirmed amount at the live rate.
 */
export function hasBlockPrices(state: StateService): boolean {
  return state.env.BASE_MODULE === 'mempool' && state.env.HISTORICAL_PRICE;
}

/**
 * The rate mempool's own rows use for a transaction in the block of `blockTime`
 * (seconds), so one amount never shows two fiat values on a page. A price that cannot be loaded is no rate: the
 * amounts stand alone.
 */
export function minedRate$(state: StateService, prices: PriceService, blockTime: number): Observable<FiatRate | null> {
  if (!hasBlockPrices(state)) { return fiatRate$(state); }
  return state.fiatCurrency$.pipe(
    switchMap((currency) => prices.getBlockPrice$(blockTime, true, currency).pipe(
      map((price) => (price ? blockRate(price, currency) : null)),
      catchError((err: unknown) => {
        console.error('[fiat] the price of a block could not be loaded:', err);
        return of(null);
      }),
    )),
  );
}
