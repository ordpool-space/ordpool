import { BtcForceSatsPipe, BtcAmountDigitsPipe, BtcTableDigitsPipe } from './ordpool-btc-amount.pipe';

describe('BtcForceSatsPipe', () => {
  const pipe = new BtcForceSatsPipe();

  it('single value: tiny forces sats, zero and ordinary stay BTC', () => {
    expect(pipe.transform(49_999)).toBe(true);
    expect(pipe.transform(0)).toBe(false);
    expect(pipe.transform(12_345_678)).toBe(false);
  });

  it('pair: either tiny forces both to sats', () => {
    expect(pipe.transform(12_345_678, 49_999)).toBe(true);
    expect(pipe.transform(12_345_678, 23_456_789)).toBe(false);
  });

  it('treats a null/undefined partner as a single value', () => {
    expect(pipe.transform(12_345_678, null)).toBe(false);
    expect(pipe.transform(12_345_678, undefined)).toBe(false);
  });
});

describe('BtcAmountDigitsPipe', () => {
  const pipe = new BtcAmountDigitsPipe();

  it('single value: fewer decimals as it grows', () => {
    expect(pipe.transform(12_345_678)).toBe('1.2-3');
    expect(pipe.transform(100 * 100_000_000)).toBe('1.2-2');
  });

  it('pair: sized to the larger magnitude', () => {
    expect(pipe.transform(12_345_678, 100 * 100_000_000)).toBe('1.2-2');
  });

  it('treats a null/undefined partner as a single value', () => {
    expect(pipe.transform(12_345_678, null)).toBe('1.2-3');
  });
});

describe('BtcTableDigitsPipe', () => {
  const pipe = new BtcTableDigitsPipe();

  it('single value: full-sats digitsInfo when tiny, magnitude when BTC', () => {
    expect(pipe.transform(49_999)).toBe('1.8-8');
    expect(pipe.transform(12_345_678)).toBe('1.2-3');
  });

  it('pair: full-sats when either tiny', () => {
    expect(pipe.transform(12_345_678, 49_999)).toBe('1.8-8');
    expect(pipe.transform(12_345_678, 23_456_789)).toBe('1.2-3');
  });

  it('keeps the 3-decimal default for a missing value', () => {
    expect(pipe.transform(null)).toBe('1.2-3');
    expect(pipe.transform(undefined)).toBe('1.2-3');
  });
});
