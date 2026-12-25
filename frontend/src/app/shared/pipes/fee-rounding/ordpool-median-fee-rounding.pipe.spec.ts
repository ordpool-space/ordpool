import { medianFeeRoundingMode, MedianFeeRoundingPipe } from './ordpool-median-fee-rounding.pipe';

describe('medianFeeRoundingMode', () => {

  // Below 10 sat/vB: null, so the FeeRoundingPipe keeps the sub-10 decimals.
  it.each([0.15, 0.49, 0.51, 9.9, 9.996])('returns null for a sub-10 rate (%p)', (fee) => {
    expect(medianFeeRoundingMode(fee)).toBeNull();
  });

  // 10 sat/vB and above: whole numbers.
  it.each([10, 38])('returns \'1.0-0\' at or above 10 (%p)', (fee) => {
    expect(medianFeeRoundingMode(fee)).toBe('1.0-0');
  });

  it('treats exactly 10 as whole (inclusive boundary)', () => {
    expect(medianFeeRoundingMode(9.9)).toBeNull();
    expect(medianFeeRoundingMode(10)).toBe('1.0-0');
  });

});

describe('MedianFeeRoundingPipe', () => {

  it('delegates to medianFeeRoundingMode', () => {
    const pipe = new MedianFeeRoundingPipe();
    expect(pipe.transform(0.17)).toBeNull();
    expect(pipe.transform(38)).toBe('1.0-0');
  });

});
