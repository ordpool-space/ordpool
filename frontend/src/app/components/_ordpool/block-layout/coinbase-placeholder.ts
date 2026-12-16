import { TransactionStripped } from '@interfaces/node-api.interface';

/**
 * The place of a projected block's coinbase. Every mined block starts with
 * its coinbase, so a projected block reserves that place before its first
 * transaction; the transactions behind it then keep their places when the
 * block is mined. See docs/block-visualisation-concept.md, section 4.5.
 */
export const COINBASE_PLACEHOLDER_TXID = 'ordpool-coinbase-placeholder';

export function isCoinbasePlaceholder(txid: string): boolean {
  return txid === COINBASE_PLACEHOLDER_TXID;
}

/** Mainnet's subsidy halving interval, Bitcoin Core `consensus.nSubsidyHalvingInterval`. */
const HALVING_INTERVAL = 210_000;
/** The first block's subsidy, 50 BTC in sats. */
const INITIAL_SUBSIDY = 50 * 100_000_000;

/**
 * The block subsidy at `height`, in sats: Bitcoin Core's `GetBlockSubsidy`
 * (50 BTC halved every 210,000 blocks, nothing from the 64th halving on).
 * Core shifts right; dividing by a power of two and flooring is the same
 * for these integers and stays exact beyond JavaScript's 32-bit shifts.
 */
export function blockSubsidy(height: number): number {
  const halvings = Math.floor(height / HALVING_INTERVAL);
  if (halvings >= 64) {
    return 0;
  }
  return Math.floor(INITIAL_SUBSIDY / Math.pow(2, halvings));
}

/**
 * The placeholder for the coinbase of a projected block.
 *
 * @param vsize the vsize of the latest mined block's coinbase: coinbase sizes
 *   differ by pool, the latest is the best known value
 * @param height the projected block's height
 * @param totalFees the projected block's fees, in sats
 */
export function coinbasePlaceholder(vsize: number, height: number, totalFees: number): TransactionStripped {
  // No fee and placed first: the layouts treat it as the coinbase.
  return { txid: COINBASE_PLACEHOLDER_TXID, fee: 0, vsize, value: blockSubsidy(height) + totalFees, rate: 0 };
}

/** The transactions of a projected block with the coinbase placeholder in front. */
export function withCoinbasePlaceholder<T extends TransactionStripped>(txs: readonly T[], placeholder: TransactionStripped | null): TransactionStripped[] {
  const rest = txs.filter((tx) => !isCoinbasePlaceholder(tx.txid));
  return placeholder ? [placeholder, ...rest] : rest;
}
