import { Observable, combineLatest, map } from 'rxjs';
import { StateService } from '../../services/state.service';

/** The live rate of the selected fiat currency, per bitcoin. */
export interface FiatRate {
  currency: string;
  rate: number;
}

/**
 * The live rate for the selected fiat currency, or null while there is none.
 * A form shows a fiat amount only with a live rate and otherwise shows sats
 * alone (HQ FORM-CONCEPT.md, the cost line); `app-fiat` would render 0.
 */
export function fiatRate$(state: StateService): Observable<FiatRate | null> {
  return combineLatest([state.conversions$, state.fiatCurrency$]).pipe(
    map(([conversions, currency]) => (conversions && conversions[currency] > 0 ? { currency, rate: conversions[currency] } : null)),
  );
}

/** `sats` in the fiat currency of `fiat`, for the `fiatCurrency` pipe. */
export function satsToFiat(fiat: FiatRate, sats: number): number {
  return (fiat.rate * sats) / 100_000_000;
}
