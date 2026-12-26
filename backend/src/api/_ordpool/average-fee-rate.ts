/**
 * The average fee rate of a block in sat/vB, with its decimals: all fees over
 * the block's own virtual size, both of which every row of `blocks` carries.
 * Bitcoin Core's `getblockstats` answers `avgfeerate` in whole sat/vB, so a
 * block that pays 0.2 sat/vB reads as 0 there.
 */
export function averageFeeRate(totalFees: number, weight: number): number {
  return weight > 0 ? totalFees / (weight / 4) : 0;
}
