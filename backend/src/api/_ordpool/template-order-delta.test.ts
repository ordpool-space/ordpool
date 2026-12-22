jest.mock('../../logger', () => ({ __esModule: true, default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), err: jest.fn(), notice: jest.fn() } }));

import mempoolBlocks from '../mempool-blocks';
import { MempoolBlockDelta, MempoolBlockWithTransactions, TransactionClassified } from '../../mempool.interfaces';

// The projected-block delta as the websocket sends it: the upstream fields
// plus the template order, through MempoolBlocks' own delta calculation.
const tx = (txid: string, rate = 1): TransactionClassified => ({ txid, fee: 100 * rate, vsize: 100, value: 0, rate, flags: '0', time: 0 } as TransactionClassified);
const block = (...txs: TransactionClassified[]): MempoolBlockWithTransactions => ({ transactions: txs } as unknown as MempoolBlockWithTransactions);
const deltas = (prev: MempoolBlockWithTransactions[], next: MempoolBlockWithTransactions[]): MempoolBlockDelta[] =>
  (mempoolBlocks as unknown as { calculateMempoolDeltas: (p: MempoolBlockWithTransactions[], n: MempoolBlockWithTransactions[]) => MempoolBlockDelta[] })
    .calculateMempoolDeltas(prev, next);

describe('projected-block delta with the template order', () => {
  it('carries the runs when an added transaction is selected ahead of kept ones', () => {
    const [d] = deltas([block(tx('a'), tx('b'))], [block(tx('x', 9), tx('a'), tx('b'))]);
    expect(d.added.map((t) => t[0])).toEqual(['x']);
    expect(d.removed).toEqual([]);
    // reference a b x: the template reads x, then a b
    expect(d.ordpoolOrder).toEqual([2, 1, 0, 2]);
  });

  it('leaves the field out when appending keeps the template order', () => {
    const [d] = deltas([block(tx('a'), tx('b'))], [block(tx('a'), tx('b'), tx('x'))]);
    expect('ordpoolOrder' in d).toBe(false);
  });

  it('leaves the field out for a block that appears or disappears whole', () => {
    const d = deltas([block(tx('a'))], [block(tx('b')), block(tx('c'), tx('d'))]);
    expect(d[1].added.map((t) => t[0])).toEqual(['c', 'd']);
    expect('ordpoolOrder' in d[1]).toBe(false);
  });
});
