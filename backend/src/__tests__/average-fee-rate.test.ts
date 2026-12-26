import { averageFeeRate } from '../api/_ordpool/average-fee-rate';

describe('averageFeeRate', () => {
  it('is all fees over the virtual size, with its decimals (block 981527)', () => {
    expect(averageFeeRate(552_566, 3_994_052)).toBeCloseTo(0.5533888, 6);
  });
  it('is 0 for a block without fees, and for one whose weight is not known', () => {
    expect([averageFeeRate(0, 1200), averageFeeRate(10, 0)]).toEqual([0, 0]);
  });
});
