const SATS_PER_BTC = 100_000_000;

// app-amount renders the WHOLE sats number (`satoshis | number`) only at this
// digitsInfo; at any other value its sats branch abbreviates through
// amountShortener ("45.0k sats"). The block total-fee cells want the full
// "45,000 sats", so they pass this when the amount renders as sats.
const FULL_SATS_DIGITS = '1.8-8';

function isBlank(sats: number | null | undefined): boolean {
  return sats == null || Number.isNaN(sats);
}

/**
 * Whether a BTC amount shown inline should render as sats instead of BTC: sats
 * when BTC would round away to a misleading "0.000 BTC" (under 0.0005 BTC) or be
 * too long even without decimals (99,999.5 BTC and up), BTC otherwise. Zero is
 * never "small", so it stays BTC ("0 BTC"); an empty block is not a tiny amount.
 * A missing value stays BTC too (nothing to force). Pass the result to
 * `app-amount`'s `[forceSats]` so the sats view wins over the BTC view mode
 * exactly where BTC would otherwise read as zero.
 */
export function btcAmountForceSats(sats: number | null | undefined): boolean {
  if (isBlank(sats)) {
    return false;
  }
  const btc = Math.abs(sats) / SATS_PER_BTC;
  return sats !== 0 && (btc < 0.0005 || btc >= 99_999.5);
}

/**
 * The digitsInfo for a BTC amount shown inline: fewer decimals as the value
 * grows. A missing value keeps the default 3-decimal form. This is the SHORT
 * form: where it resolves to sats (via a tiny value), `app-amount` abbreviates
 * through amountShortener, which suits the narrow block cubes and the mempool
 * strip. Pass to `app-amount`'s `[digitsInfo]`.
 */
export function btcAmountDigits(sats: number | null | undefined): string {
  if (isBlank(sats)) {
    return '1.2-3';
  }
  const btc = Math.abs(sats) / SATS_PER_BTC;
  if (btc < 99.9995) {
    return '1.2-3';
  }
  return btc < 999.995 ? '1.2-2' : '1.0-0';
}

/**
 * The digitsInfo for a total-fee cell in a table (block, block-preview,
 * blocks-list, mempool-block): same as {@link btcAmountDigits} for a BTC-shown
 * value, but the FULL sats number when the value renders as sats, so a table
 * reads "45,000 sats" rather than amountShortener's "45.0k sats".
 */
export function btcTableDigits(sats: number | null | undefined): string {
  return btcAmountForceSats(sats) ? FULL_SATS_DIGITS : btcAmountDigits(sats);
}

/**
 * The shared unit for two amounts shown side by side for comparison (a block's
 * expected vs actual fees, an orphan's two competing blocks): sats if EITHER
 * would render as sats, so a reader never compares "0.001 BTC" with "45,000
 * sats". Feed the same result to both `app-amount`s' `[forceSats]`.
 */
export function btcAmountPairForceSats(a: number | null | undefined, b: number | null | undefined): boolean {
  return btcAmountForceSats(a) || btcAmountForceSats(b);
}

/**
 * The shared short-form digitsInfo for two amounts shown side by side, sized to
 * the larger magnitude so neither is over-truncated.
 */
export function btcAmountPairDigits(a: number | null | undefined, b: number | null | undefined): string {
  const av = isBlank(a) ? 0 : Math.abs(a);
  const bv = isBlank(b) ? 0 : Math.abs(b);
  return btcAmountDigits(av >= bv ? a : b);
}

/**
 * The table (full-sats) digitsInfo for a side-by-side pair: the full sats form
 * when the pair renders as sats, the larger magnitude's BTC decimals otherwise.
 */
export function btcTablePairDigits(a: number | null | undefined, b: number | null | undefined): string {
  return btcAmountPairForceSats(a, b) ? FULL_SATS_DIGITS : btcAmountPairDigits(a, b);
}
