import { btcAmountForceSats, btcAmountDigits, btcTableDigits, btcAmountPairForceSats, btcAmountPairDigits, btcTablePairDigits } from './ordpool-btc-amount';

describe('btcAmountForceSats', () => {

  // Boundary: with BTC digitsInfo 1.2-3 everything under 0.0005 BTC (< 50 000
  // sats) rounds to 0.000, so those render as sats instead.
  it('forces sats just under the 0.0005 BTC boundary (49 999 sats)', () => {
    expect(btcAmountForceSats(49_999)).toBe(true);
  });

  it('stays BTC exactly at 0.0005 BTC (50 000 sats)', () => {
    expect(btcAmountForceSats(50_000)).toBe(false);
  });

  it('keeps zero as BTC (an empty block is not a small amount)', () => {
    expect(btcAmountForceSats(0)).toBe(false);
  });

  it('forces sats for a huge amount (>= 99 999.5 BTC)', () => {
    expect(btcAmountForceSats(100_000 * SATS())).toBe(true);
  });

  it('stays BTC for an ordinary block total fee', () => {
    expect(btcAmountForceSats(12_345_678)).toBe(false); // ~0.123 BTC
  });

});

describe('btcAmountDigits', () => {
  it('uses 3 decimals below ~100 BTC', () => expect(btcAmountDigits(12_345_678)).toBe('1.2-3'));
  it('uses 2 decimals from ~100 BTC', () => expect(btcAmountDigits(100 * SATS())).toBe('1.2-2'));
  it('uses whole BTC from ~1000 BTC', () => expect(btcAmountDigits(1000 * SATS())).toBe('1.0-0'));
});

describe('pair helpers (side-by-side comparison share one unit)', () => {

  it('forces sats for both when either value is tiny', () => {
    expect(btcAmountPairForceSats(49_999, 12_345_678)).toBe(true); // one tiny, one normal
    expect(btcAmountPairForceSats(12_345_678, 49_999)).toBe(true);
  });

  it('keeps both in BTC when neither is tiny', () => {
    expect(btcAmountPairForceSats(12_345_678, 23_456_789)).toBe(false);
  });

  it('sizes the shared decimals to the larger magnitude', () => {
    expect(btcAmountPairDigits(100 * SATS(), 12_345_678)).toBe('1.2-2'); // 100 BTC vs 0.12 BTC -> 2dp
    expect(btcAmountPairDigits(12_345_678, 12_345_678)).toBe('1.2-3');
  });

});

describe('btcTableDigits (full sats in tables)', () => {
  // A forced-sats value gets 1.8-8, the digitsInfo at which app-amount prints
  // the whole number ("45,000 sats") instead of amountShortener's "45.0k sats".
  it('uses the full-sats digitsInfo when the value renders as sats', () => {
    expect(btcTableDigits(49_999)).toBe('1.8-8');
    expect(btcTableDigits(100_000 * SATS())).toBe('1.8-8'); // huge
  });

  it('uses the BTC magnitude digits when the value renders as BTC', () => {
    expect(btcTableDigits(12_345_678)).toBe('1.2-3');
    expect(btcTableDigits(100 * SATS())).toBe('1.2-2');
  });

  it('keeps 3-decimal BTC for zero and for a missing value', () => {
    expect(btcTableDigits(0)).toBe('1.2-3');
    expect(btcTableDigits(null)).toBe('1.2-3');
    expect(btcTableDigits(undefined)).toBe('1.2-3');
  });

  it('pair: full sats when either is tiny, else the larger BTC magnitude', () => {
    expect(btcTablePairDigits(49_999, 12_345_678)).toBe('1.8-8');
    expect(btcTablePairDigits(12_345_678, 100 * SATS())).toBe('1.2-2');
    expect(btcTablePairDigits(12_345_678, undefined)).toBe('1.2-3');
  });
});

describe('missing values (undefined / null)', () => {
  // totalFees can be undefined (block?.extras.totalFees); a missing value is not
  // a tiny one, so it stays BTC with the former 3-decimal default, never '1.0-0'.
  it('never forces a missing value to sats', () => {
    expect(btcAmountForceSats(undefined)).toBe(false);
    expect(btcAmountForceSats(null)).toBe(false);
    expect(btcAmountForceSats(NaN)).toBe(false);
  });

  it('keeps the 3-decimal default for a missing value (not 1.0-0)', () => {
    expect(btcAmountDigits(undefined)).toBe('1.2-3');
    expect(btcAmountDigits(null)).toBe('1.2-3');
    expect(btcAmountDigits(NaN)).toBe('1.2-3');
  });
});

function SATS(): number { return 100_000_000; }
