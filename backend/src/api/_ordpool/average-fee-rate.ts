/**
 * The average fee rate of a block in sat/vB, with its decimals: all fees over
 * the virtual size of the transactions that pay them. `weight` is `total_weight`
 * of Bitcoin Core's `getblockstats`, the weight of all transactions but the
 * coinbase. The weight of the block also holds the coinbase, the header and the
 * transaction count, which pay nothing and outweigh the payers in a small block.
 *
 * `getblockstats` answers the same rate as `avgfeerate`, cut to whole sat/vB
 * (rpc/blockchain.cpp), so a block that pays 0.2 sat/vB reads as 0 there.
 */
export function averageFeeRate(totalFees: number, weight: number): number {
  return weight > 0 ? totalFees / (weight / 4) : 0;
}
