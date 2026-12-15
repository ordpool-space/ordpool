import { roundFeeRate } from 'ordpool-sdk';

/**
 * A fee rate as the fee bar shows it: at most two decimals, rounded half up,
 * the SDK's `roundFeeRate`, which every family page uses (and which matches
 * `app-fee-rate`'s "1.0-2"). A click on a bar segment and the value seeded into
 * the fee field use this, so the field shows the number the segment shows, and
 * the form computes with that number.
 */
export function shownFeeRate(fee: number): number {
  return roundFeeRate(fee);
}
