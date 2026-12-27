import config from '../../config';
import { TransactionStripped } from '../../mempool.interfaces';

/**
 * The median fee rate of a block in sat/vB, from its stored summary: the
 * average rate of the middle 0.25 % of the block's space, with the space
 * nobody used counted in front as free of charge.
 *
 * The value is the one `Common.calcEffectiveFeeStatistics` gives a new block,
 * to the last digit; median-fee-rate.test.ts holds the two together. It stands
 * here on its own because `Common` brings the whole backend with it, polling
 * and node connection included, which a program that only reads the database
 * must not start.
 */
export function medianFeeRate(summary: Pick<TransactionStripped, 'fee' | 'vsize' | 'rate'>[]): number {
  if (summary.length <= 1) { return 0; }
  // A first transaction without a fee is the coinbase.
  const paying = (summary[0].fee ? summary : summary.slice(1))
    .map(({ fee, vsize, rate }) => ({ weight: vsize * 4, rate: rate || (fee || 0) / vsize }))
    .sort((a, b) => a.rate - b.rate);

  const space = config.MEMPOOL.BLOCK_WEIGHT_UNITS;
  const from = Math.floor(space / 2 - space / 800);
  const to = Math.ceil(space / 2 + space / 800);
  let position = space - paying.reduce((sum, { weight }) => sum + weight, 0);
  let fees = 0;
  let counted = 0;
  for (const { weight, rate } of paying) {
    if (position >= to) { break; }
    const end = position + weight;
    if (end > from) {
      const inside = Math.min(end, to) - Math.max(position, from);
      fees += rate * (inside / 4);
      counted += inside;
    }
    position = end;
  }
  return counted ? fees / (counted / 4) : 0;
}
