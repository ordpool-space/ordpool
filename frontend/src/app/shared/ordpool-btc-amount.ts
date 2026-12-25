const SATS_PER_BTC = 100_000_000;

/**
 * Whether a BTC amount shown inline should render as sats instead of BTC: sats
 * when BTC would round away to a misleading "0.000 BTC" (under 0.0005 BTC) or be
 * too long even without decimals (99,999.5 BTC and up), BTC otherwise. Zero is
 * never "small", so it stays BTC ("0 BTC"); an empty block is not a tiny amount.
 * Pass the value to `app-amount`'s `[forceSats]` so the sats view wins over the
 * BTC view mode exactly where BTC would otherwise read as zero.
 */
export function btcAmountForceSats(sats: number): boolean {
  const btc = Math.abs(sats) / SATS_PER_BTC;
  return sats !== 0 && (btc < 0.0005 || btc >= 99_999.5);
}

/**
 * The digitsInfo for a BTC amount shown inline: fewer decimals as the value
 * grows, so it fits on one line. Pass to `app-amount`'s `[digitsInfo]`.
 */
export function btcAmountDigits(sats: number): string {
  const btc = Math.abs(sats) / SATS_PER_BTC;
  if (btc < 99.9995) {
    return '1.2-3';
  }
  return btc < 999.995 ? '1.2-2' : '1.0-0';
}

/**
 * The shared unit for two amounts shown side by side for comparison (a block's
 * expected vs actual fees, an orphan's two competing blocks): sats if EITHER
 * would render as sats, so a reader never compares "0.001 BTC" with "45 000
 * sats". Feed the same result to both `app-amount`s' `[forceSats]`.
 */
export function btcAmountPairForceSats(a: number, b: number): boolean {
  return btcAmountForceSats(a) || btcAmountForceSats(b);
}

/**
 * The shared digitsInfo for two amounts shown side by side: sized to the larger
 * magnitude so neither is over-truncated. Feed to both `app-amount`s'
 * `[digitsInfo]`.
 */
export function btcAmountPairDigits(a: number, b: number): string {
  return btcAmountDigits(Math.abs(a) >= Math.abs(b) ? a : b);
}
