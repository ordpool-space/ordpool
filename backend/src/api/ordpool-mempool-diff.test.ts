import { MempoolTransactionExtended } from '../mempool.interfaces';

/**
 * $updateMempool's diff: every cached tx whose txid is missing from bitcoind's txid
 * list leaves the cache and reaches the mempool callback as deleted; every listed
 * txid that is not cached is fetched and reaches it as new.
 *
 * Fixture: src/__tests__/api/test-data/transactions-random.json (real esplora mempool
 * transactions, upstream mempool test data), extended the way the backend extends a
 * fetched tx.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fixture: MempoolTransactionExtended[] = require('../__tests__/api/test-data/transactions-random.json');

describe('$updateMempool diff against the txid list', () => {
  // testSetup.ts replaces ./mempool with an empty module for every suite; this suite needs the real one
  const memPool = jest.requireActual('./mempool').default;
  const transactionUtils = jest.requireActual('./transaction-utils').default;

  afterAll(() => memPool.destroy());

  it('removes exactly the unlisted txs and adds exactly the unknown ones', async () => {
    const txs = fixture.map(tx => structuredClone(tx));
    const [kept1, kept2, gone, fresh] = txs;
    const cache: { [txid: string]: MempoolTransactionExtended } = {};
    for (const tx of [kept1, kept2, gone]) {
      cache[tx.txid] = tx;
    }
    await memPool.$setMempool(cache);

    const fetched: string[][] = [];
    jest.spyOn(transactionUtils, '$getMempoolTransactionsExtended').mockImplementation(async (txids: string[]) => {
      fetched.push(txids);
      return txids.map(id => transactionUtils.extendMempoolTransaction(structuredClone(txs.find(t => t.txid === id))));
    });
    const callback = jest.fn(async () => undefined);
    memPool.setAsyncMempoolChangedCallback(callback);

    await memPool.$updateMempool([kept1.txid, fresh.txid, kept2.txid], null, [], -1, 6000);

    expect(fetched).toEqual([[fresh.txid]]);
    expect(Object.keys(memPool.getMempool()).sort()).toEqual([kept1.txid, kept2.txid, fresh.txid].sort());
    expect(callback).toHaveBeenCalledTimes(1);
    const [, size, added, recentlyDeleted] = callback.mock.calls[0] as unknown as [unknown, number, MempoolTransactionExtended[], MempoolTransactionExtended[][]];
    expect(size).toBe(3);
    expect(added.map(t => t.txid)).toEqual([fresh.txid]);
    expect(recentlyDeleted[0].map(t => t.txid)).toEqual([gone.txid]);
  });
});
