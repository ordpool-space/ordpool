import { Pipe, PipeTransform } from '@angular/core';
import { btcAmountForceSats, btcAmountDigits, btcAmountPairForceSats, btcAmountPairDigits } from '@app/shared/ordpool-btc-amount';

/**
 * `[forceSats]` for an inline BTC amount: sats when BTC would read as "0.000".
 * Pass a second value (`sats | btcForceSats: other`) for two amounts shown side
 * by side, so they share one unit. See [[ordpool-btc-amount]].
 */
@Pipe({ name: 'btcForceSats', standalone: false })
export class BtcForceSatsPipe implements PipeTransform {
  transform(sats: number, other?: number | null): boolean {
    return other === undefined || other === null ? btcAmountForceSats(sats) : btcAmountPairForceSats(sats, other);
  }
}

/**
 * `[digitsInfo]` for an inline BTC amount: fewer decimals as it grows. Pass a
 * second value for a side-by-side pair so both share the larger one's decimals.
 */
@Pipe({ name: 'btcAmountDigits', standalone: false })
export class BtcAmountDigitsPipe implements PipeTransform {
  transform(sats: number, other?: number | null): string {
    return other === undefined || other === null ? btcAmountDigits(sats) : btcAmountPairDigits(sats, other);
  }
}
