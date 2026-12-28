import { averageFeeRate } from '../api/_ordpool/average-fee-rate';

describe('averageFeeRate', () => {
  it('is all fees over the virtual size of the paying transactions, with its decimals (block 981527)', () => {
    expect(averageFeeRate(552_566, 3_991_944)).toBeCloseTo(0.5536811, 6);
  });
  it('is 0 for a block without fees, and for one without a paying transaction', () => {
    expect([averageFeeRate(0, 1200), averageFeeRate(10, 0)]).toEqual([0, 0]);
  });

  // Mainnet blocks, read on 2026-12-28. `paying` is total_weight and `core` avgfeerate of Bitcoin Core's
  // getblockstats; `whole` is the weight of the whole block, with coinbase, header and transaction count.
  it.each([
    [291157, 2_837_957, 144_632, 165_212, 78],
    [344721, 10_000, 1_032, 45_096, 38],
    [955609, 14_189, 758, 8_810, 74],
  ])('block %d: cut to whole sat/vB it is what Bitcoin Core answers, which the weight of the whole block misses', (_height, fees, paying, whole, core) => {
    expect(Math.floor(averageFeeRate(fees, paying))).toBe(core);
    expect(Math.floor(averageFeeRate(fees, whole))).not.toBe(core);
  });
});
