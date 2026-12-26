import { Pipe, PipeTransform } from '@angular/core';
import {
  btcAmountForceSats,
  btcAmountDigits,
  btcTableDigits,
  btcAmountPairForceSats,
  btcAmountPairDigits,
  btcTablePairDigits,
} from '@app/shared/ordpool-btc-amount';

/**
 * `[forceSats]` for an inline BTC amount: sats when BTC would read as "0.000".
 * Pass a second value (`sats | btcForceSats: other`) for two amounts shown side
 * by side, so they share one unit. See [[ordpool-btc-amount]].
 */
@Pipe({ name: 'btcForceSats', standalone: false })
export class BtcForceSatsPipe implements PipeTransform {
  transform(sats: number | null | undefined, other?: number | null): boolean {
    return other === undefined || other === null ? btcAmountForceSats(sats) : btcAmountPairForceSats(sats, other);
  }
}

/**
 * Short-form `[digitsInfo]`: where it resolves to sats, `app-amount` abbreviates
 * ("45.0k sats"), which suits the narrow block cubes and the mempool strip.
 * Pass a second value for a side-by-side pair so both share the larger one's
 * decimals.
 */
@Pipe({ name: 'btcAmountDigits', standalone: false })
export class BtcAmountDigitsPipe implements PipeTransform {
  transform(sats: number | null | undefined, other?: number | null): string {
    return other === undefined || other === null ? btcAmountDigits(sats) : btcAmountPairDigits(sats, other);
  }
}

/**
 * Full-form `[digitsInfo]` for table total-fee cells: the WHOLE sats number
 * ("45,000 sats") when the amount renders as sats, instead of the abbreviated
 * form. Pass a second value for a side-by-side pair.
 */
@Pipe({ name: 'btcTableDigits', standalone: false })
export class BtcTableDigitsPipe implements PipeTransform {
  transform(sats: number | null | undefined, other?: number | null): string {
    return other === undefined || other === null ? btcTableDigits(sats) : btcTablePairDigits(sats, other);
  }
}
