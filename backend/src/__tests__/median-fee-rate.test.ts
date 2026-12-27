import { medianFeeRate } from '../api/_ordpool/median-fee-rate';
import { Common } from '../api/common';

type Tx = { txid: string; fee: number; vsize: number; rate?: number };

/** What the backend stores for a new block with these transactions. */
const ofBackend = (summary: Tx[]): number => Common.calcEffectiveFeeStatistics(
  summary.map((tx) => ({ txid: tx.txid, weight: tx.vsize * 4, fee: tx.fee, effectiveFeePerVsize: tx.rate }))).medianFee;

/** A fixed sequence of numbers in [0, 1), so every run sees the same blocks. */
function sequence(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
}

/** A block of `count` transactions that fill about `fullness` of it, with or without a coinbase in front. */
function block(seed: number, count: number, fullness: number, hasCoinbase: boolean): Tx[] {
  const next = sequence(seed);
  const size = 1_000_000 * fullness / count;
  const txs = Array.from({ length: count }, (_, i): Tx => {
    const vsize = Math.ceil(size * (0.5 + next()) * 4) / 4;
    const paid = 0.1 + next() ** 4 * 60;
    // Every tenth rate is missing: then the fee and the size give it.
    return { txid: String(i), vsize, fee: Math.round(paid * vsize) || 1, rate: i % 10 ? paid : undefined };
  });
  return hasCoinbase ? [{ txid: 'coinbase', vsize: 250.25, fee: 0, rate: 0 }, ...txs] : txs;
}

describe('medianFeeRate', () => {
  test('is the median the backend stores for a new block, to the last digit', () => {
    const medians = new Set<number>();
    // Around half full the median turns from 0 into a rate, and more than full is a block over the limit.
    for (const fullness of [0.3, 0.499, 0.5, 0.501, 0.75, 0.98, 1, 1.02]) {
      for (const count of [1, 2, 3, 40, 3_000]) {
        for (const hasCoinbase of [true, false]) {
          for (let seed = 1; seed <= 12; seed++) {
            const summary = block(seed, count, fullness, hasCoinbase);
            const median = medianFeeRate(summary as never);
            expect(median).toBe(ofBackend(summary));
            medians.add(median);
          }
        }
      }
    }
    // The comparison says nothing if both sides only ever answer the same few numbers.
    expect(medians.size).toBeGreaterThan(100);
  });

  test('a block with nothing but its coinbase, and one without transactions, have a median of 0', () => {
    expect([medianFeeRate([]), medianFeeRate([{ fee: 0, vsize: 250, rate: 0 }])]).toEqual([0, 0]);
  });

  test('the empty half of a block pays nothing, so its median is 0', () => {
    const coinbase = { fee: 0, vsize: 100, rate: 0 };
    expect(medianFeeRate([coinbase, { fee: 7_800_000, vsize: 400_000, rate: 19.5 }])).toBe(0);
    expect(medianFeeRate([coinbase, { fee: 200_000, vsize: 800_000, rate: 0.25 }])).toBe(0.25);
  });
});
