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

  // With the cluster mempool in its worker, $updateMempool awaits the worker. During that round
  // trip HTTP readers (/api/v1/cpfp, the tx page, the mempool-blocks endpoints) see the cache:
  // it must still hold the deleted txs (previous membership, as during the esplora fetch),
  // and lose them once the worker has answered.
  describe('the cache during the cluster worker round trip', () => {
    const config = jest.requireActual('../config').default;
    const { OrdpoolClusterMempoolClient } = jest.requireActual('../cluster-mempool/ordpool-cluster-mempool-client');
    const saved = config.MEMPOOL.CLUSTER_MEMPOOL;
    // Under ts-jest the worker thread compiles its TypeScript with ts-node
    // before it can answer: about half a second on an idle machine, many
    // seconds when the host is busy. That cost is paid here, once, by waiting
    // for the shared worker's first answer ($setMempool awaits $ready()); the
    // test below then waits only for the round trip it is about.
    const WORKER_BOOT_TIMEOUT_MS = 60_000;
    beforeAll(async () => {
      process.env.MEMPOOL_CONFIG_FILE = require('path').resolve(__dirname, '../../mempool-config.test.json');
      config.MEMPOOL.CLUSTER_MEMPOOL = true;
      await memPool.$setMempool({});
    }, WORKER_BOOT_TIMEOUT_MS);
    afterAll(async () => {
      config.MEMPOOL.CLUSTER_MEMPOOL = saved;
      await OrdpoolClusterMempoolClient.$terminate();
    });

    it('keeps the deleted txs in the cache until the worker has answered', async () => {
      const txs = fixture.map(tx => structuredClone(tx));
      const [kept, gone, fresh] = txs;
      jest.spyOn(transactionUtils, '$getMempoolTransactionsExtended').mockImplementation(async (txids: string[]) =>
        txids.map(id => transactionUtils.extendMempoolTransaction(structuredClone(fixture.find(t => t.txid === id)))));
      await memPool.$setMempool({ [kept.txid]: kept, [gone.txid]: gone });
      memPool.setAsyncMempoolChangedCallback(jest.fn(async () => undefined));
      expect(memPool.getMempool()[gone.txid].clusterId).toEqual(expect.any(Number));

      const client = memPool.clusterMempool;
      const apply = client.applyMempoolChange.bind(client);
      const seen: { during?: string[]; worker?: string[] } = {};
      client.applyMempoolChange = (diff) => {
        const pending = apply(diff);
        // what a request handled while the worker computes reads
        seen.during = Object.keys(memPool.getMempool());
        return pending.then(() => { seen.worker = Object.keys(memPool.getMempool()); });
      };

      await memPool.$updateMempool([kept.txid, fresh.txid], null, [], -1, 6000);

      expect(seen.during).toEqual([kept.txid, gone.txid, fresh.txid]);
      expect(seen.worker).toEqual([kept.txid, gone.txid, fresh.txid]);
      expect(Object.keys(memPool.getMempool())).toEqual([kept.txid, fresh.txid]);
      expect(memPool.getMempool()[fresh.txid].clusterId).toEqual(expect.any(Number));
    });
  });

  // The poll reads the cache size and walks the cache keys from a maintained key set
  // (mempoolCacheKeys) instead of enumerating the cache object.
  describe('the maintained key set', () => {
    const logger = require('../logger');
    let callback: jest.Mock;
    let txs: MempoolTransactionExtended[];

    function poll(txids: string[]): Promise<void> {
      return memPool.$updateMempool(txids, null, [], -1, 6000);
    }
    function lastCall(): { size: number; added: string[]; deleted: string[] } {
      const [, size, added, recentlyDeleted] = callback.mock.calls[callback.mock.calls.length - 1] as unknown as [unknown, number, MempoolTransactionExtended[], MempoolTransactionExtended[][]];
      return { size, added: added.map(t => t.txid), deleted: recentlyDeleted[0].map(t => t.txid) };
    }

    beforeEach(async () => {
      txs = fixture.map(tx => structuredClone(tx));
      jest.spyOn(transactionUtils, '$getMempoolTransactionsExtended').mockImplementation(async (txids: string[]) =>
        txids.map(id => transactionUtils.extendMempoolTransaction(structuredClone(fixture.find(t => t.txid === id)))));
      const cache: { [txid: string]: MempoolTransactionExtended } = {};
      for (const tx of txs.slice(0, 3)) {
        cache[tx.txid] = tx;
      }
      await memPool.$setMempool(cache);
      callback = jest.fn(async () => undefined);
      memPool.setAsyncMempoolChangedCallback(callback);
      (logger.err as jest.Mock).mockClear();
    });

    it('deletes in the cache\'s insertion order, not in the order of the txid list', async () => {
      const [a, b, c] = txs;
      await poll([b.txid]);
      expect(lastCall().deleted).toEqual([a.txid, c.txid]);
      expect(lastCall().size).toBe(1);
    });

    it('a tx added by a poll is deleted by a later one, and the size follows', async () => {
      const [a, b, c, d] = txs;
      await poll([a.txid, b.txid, c.txid, d.txid]);
      expect(lastCall()).toEqual({ size: 4, added: [d.txid], deleted: [] });
      await poll([a.txid, c.txid]);
      expect(lastCall()).toEqual({ size: 2, added: [], deleted: [b.txid, d.txid] });
      expect(Object.keys(memPool.getMempool())).toEqual([a.txid, c.txid]);
      await poll([a.txid]);
      expect(lastCall()).toEqual({ size: 1, added: [], deleted: [c.txid] });
    });

    it('deleteFromMempoolCache (the block path) keeps the size in step', async () => {
      const [a, b, c, d] = txs;
      memPool.deleteFromMempoolCache(b.txid);
      await poll([a.txid, c.txid, d.txid]);
      expect(lastCall()).toEqual({ size: 3, added: [d.txid], deleted: [] });
    });

    it('a delete that bypasses the key set is found by the periodic check, logged and repaired', async () => {
      const [a, b, c] = txs;
      delete memPool.getMempool()[b.txid];
      (memPool as any).mempoolCacheKeysChecked = 99;
      await poll([a.txid, c.txid]);
      expect(logger.err).toHaveBeenCalledWith(expect.stringContaining('mempoolCacheKeys out of step'));
      // nothing changed against the repaired keys, so no callback
      expect(callback).not.toHaveBeenCalled();
      await poll([a.txid]);
      expect(lastCall()).toEqual({ size: 1, added: [], deleted: [c.txid] });
    });
  });
});
