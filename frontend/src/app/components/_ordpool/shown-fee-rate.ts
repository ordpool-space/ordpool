import { formatNumber } from '@angular/common';

/**
 * A fee rate as the fee bar shows it: `app-fee-rate` with rounding "1.0-2",
 * at most two decimals, rounded by the same `formatNumber`. A click on a bar
 * segment and the value seeded into the fee field use this, so the field shows
 * the number the segment shows, and the form computes with that number.
 */
export function shownFeeRate(fee: number): number {
  return Number(formatNumber(fee, 'en-US', '1.0-2').replace(/,/g, ''));
}
