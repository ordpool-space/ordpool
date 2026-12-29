import { getEmptyStats } from 'ordpool-parser';
import { createPool } from 'mysql2/promise';

/** The chain the mocked node serves: height -> hash of the best chain, hash -> block. */
const mockChain = { tip: 0, best: new Map<number, string>(), blocks: new Map<string, any>() };

jest.mock('../api/bitcoin/bitcoin-api-factory', () => {
  const api = {
    $getBlockHeightTip: async () => mockChain.tip,
    $getBlockHash: async (height: number) => mockChain.best.get(height),
    $getBlock: async (hash: string) => mockChain.blocks.get(hash),
    $getTxsForBlock: async (hash: string) => [{
      txid: 'aa'.repeat(32), fee: 0, vin: [{ is_coinbase: true, txid: '00'.repeat(32), vout: 4294967295, scriptsig: '00', witness: [] }], vout: [],
      status: { confirmed: true, block_hash: hash, block_height: mockChain.blocks.get(hash).height },
    }],
  };
  return { __esModule: true, default: api, bitcoinCoreApi: api };
});
jest.mock('../api/bitcoin/bitcoin-client', () => ({
  __esModule: true,
  default: {
    getBlockchainInfo: async () => ({ blocks: mockChain.tip, headers: mockChain.tip }),
    getBlock: async (hash: string) => {
      const block = mockChain.blocks.get(hash);
      return { ...block, hash, time: block.timestamp, bits: '1', nTx: 1, tx: [{ txid: 'aa'.repeat(32), fee: 0, vin: [{ coinbase: '00' }], vout: [] }] };
    },
  },
}));
jest.mock('../api/block-processor', () => ({
  __esModule: true,
  default: {
    $processNewBlock: async (block: any) => ({
      blockExtended: mockChain.blocks.get(block.id),
      blockSummary: { id: block.id, transactions: [] },
      cpfpSummary: { transactions: [] },
    }),
  },
}));

import config from '../config';
import DB from '../database';
import blocks from '../api/blocks';
import chainTips from '../api/chain-tips';
import mining from '../api/mining/mining';
import websocketHandler from '../api/websocket-handler';
import statistics from '../api/statistics/statistics';
import indexer from '../indexer';
import ordpoolIndexer from '../ordpool-indexer';
import ordpoolMissingStats from '../api/ordpool-missing-stats';
import BlocksRepository from '../repositories/BlocksRepository';
import OrdpoolBlocksRepository from '../repositories/OrdpoolBlocksRepository';
import OrdpoolSkippedBlocksRepository from '../repositories/OrdpoolSkippedBlocksRepository';
import { cleanupOrdpoolStats, cleanupTestData, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * A block and its ordpool stats are saved in two steps. The block is what the
 * main loop, the reorg handling and the block pages stand on, so it is stored
 * even when the stats are not; the missing-stats indexer then retries them.
 * The database itself refuses the stats here (a trigger on one height), and an
 * outage is a pool that points at a closed port.
 */
describe('a block is stored even when its stats are not (integration, live MariaDB)', () => {
  const BASE = 900_001; // not a retarget height, and none follows within a test
  const REFUSED = BASE + 1;
  let poolsRowId: number;

  const hashOf = (height: number, fork = 0): string => (fork * 0x10000000 + height).toString(16).padStart(64, '0');

  function mine(height: number, fork = 0, parentFork = fork): string {
    const id = hashOf(height, fork);
    mockChain.blocks.set(id, {
      id, height, timestamp: 1_780_000_000 + height - BASE, mediantime: 1_780_000_000, size: 1000, weight: 4000, tx_count: 1,
      difficulty: 1, version: 1, bits: 1, nonce: 1, merkle_root: '00', previousblockhash: hashOf(height - 1, parentFork), stale: false,
      extras: {
        coinbaseRaw: '', pool: { id: 0, name: 'Unknown', slug: 'unknown' }, totalFees: 0, feeRange: [0, 0, 0, 0, 0, 0, 0], medianFee: 0,
        reward: 0, avgFee: 0, avgFeeRate: 0, coinbaseAddress: null, coinbaseAddresses: [], coinbaseSignature: '',
        coinbaseSignatureAscii: '', avgTxSize: 0, totalInputs: 0, totalOutputs: 0, totalOutputAmt: 0, medianFeeAmt: 0,
        feePercentiles: [], segwitTotalTxs: 0, segwitTotalSize: 0, segwitTotalWeight: 0, header: '', utxoSetChange: 0,
        utxoSetSize: null, totalInputAmt: null, firstSeen: null, ordpoolStats: getEmptyStats(),
      },
    });
    mockChain.best.set(height, id);
    mockChain.tip = Math.max(mockChain.tip, height);
    return id;
  }

  const storedBlocks = async (): Promise<string[]> => {
    const [rows]: any[] = await DB.query('SELECT hash FROM blocks WHERE stale = 0 ORDER BY height');
    return rows.map((r: any) => r.hash);
  };
  const storedStats = async (): Promise<string[]> => {
    const [rows]: any[] = await DB.query('SELECT hash FROM ordpool_stats ORDER BY height');
    return rows.map((r: any) => r.hash);
  };

  const refuseStats = (): Promise<unknown> => DB.query(`
    CREATE TRIGGER refuse_stats BEFORE INSERT ON ordpool_stats FOR EACH ROW
    IF NEW.height = ${REFUSED} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stats refused'; END IF`);
  const acceptStats = (): Promise<unknown> => DB.query('DROP TRIGGER IF EXISTS refuse_stats');

  /** Points the backend at a closed port; the returned function brings the database back. */
  function takeDatabaseDown(): () => Promise<void> {
    const real = (DB as any).pool;
    const closed = createPool({ host: '127.0.0.1', port: 1, user: 'none' });
    (DB as any).pool = closed;
    return async () => {
      (DB as any).pool = real;
      await closed.end();
    };
  }

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await acceptStats();
    await cleanupTestData();
    await cleanupOrdpoolStats();
    poolsRowId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await DB.query('UPDATE pools SET unique_id = 0 WHERE id = ?', [poolsRowId]);

    mockChain.tip = 0;
    mockChain.best.clear();
    mockChain.blocks.clear();
    mine(BASE);
    await BlocksRepository.$saveBlockInDatabase(mockChain.blocks.get(hashOf(BASE)));
    (blocks as any).blocks = [mockChain.blocks.get(hashOf(BASE))];
    (blocks as any).blockSummaries = [];
    (blocks as any).currentBlockHeight = BASE;
    (blocks as any).lastDifficultyAdjustmentTime = 1;

    (ordpoolMissingStats as any).failureCount = new Map();
    ordpoolMissingStats.fallbackUntil = null;
    (ordpoolIndexer as any).sleepUntil = 0;
    (ordpoolIndexer as any).failureCount = 0;
    (ordpoolIndexer as any).timeoutId = null;
    ordpoolIndexer.setTimeoutFn = (() => 1) as any;

    // What surrounds the block row: mempool, miner lookup, websocket, other indexers.
    const service = blocks as any;
    jest.spyOn(service, '$getTransactionsExtended').mockResolvedValue([{ txid: 'aa'.repeat(32), fee: 0, vin: [{ scriptsig: '00', is_coinbase: true }], vout: [] }]);
    jest.spyOn(service, '$findBlockMiner').mockResolvedValue({ id: 0, name: 'Unknown', slug: 'unknown' });
    jest.spyOn(service, '$applyBlockTransactionsToMempool').mockResolvedValue({ rbfTransactions: {} });
    jest.spyOn(service, '$getBlockExtended').mockImplementation(async (block: any) => mockChain.blocks.get(block.id));
    jest.spyOn(service, '$getStrippedBlockTransactions').mockResolvedValue([]);
    jest.spyOn(service, '$saveBlockData').mockResolvedValue(undefined);
    jest.spyOn(chainTips, 'updateOrphanedBlocks').mockResolvedValue(undefined);
    jest.spyOn(chainTips, 'isOrphaned').mockReturnValue(false);
    jest.spyOn(mining, '$indexDifficultyAdjustments').mockResolvedValue(undefined);
    jest.spyOn(mining, '$rebuildPoolsStatsCache').mockResolvedValue(undefined);
    jest.spyOn(websocketHandler, 'handleNewBlock').mockResolvedValue(undefined);
    jest.spyOn(websocketHandler, 'handleReorg').mockReturnValue(undefined);
    jest.spyOn(statistics, 'runStatistics').mockResolvedValue(undefined);
    jest.spyOn(indexer, 'scheduleSingleTask').mockReturnValue(undefined);
    jest.spyOn(indexer, 'reindex').mockReturnValue(undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await acceptStats();
  });

  afterAll(async () => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
  });

  test('the main loop stores the block and goes on to the next one', async () => {
    await refuseStats();
    mine(REFUSED);
    mine(REFUSED + 1);

    await expect(blocks.$updateBlocks()).resolves.toBe(2);

    expect(await storedBlocks()).toEqual([hashOf(BASE), hashOf(REFUSED), hashOf(REFUSED + 1)]);
    expect(await storedStats()).toEqual([hashOf(BASE), hashOf(REFUSED + 1)]);
    const open = await OrdpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(BASE, 10);
    expect(open.map((b) => [b.id, b.txCount])).toEqual([[hashOf(REFUSED), mockChain.blocks.get(hashOf(REFUSED)).tx_count]]);
  });

  test('the retry stores the stats as soon as they are accepted', async () => {
    await refuseStats();
    mine(REFUSED);
    await blocks.$updateBlocks();
    await acceptStats();

    await ordpoolIndexer.run();

    expect(await storedStats()).toEqual([hashOf(BASE), hashOf(REFUSED)]);
    expect(await OrdpoolSkippedBlocksRepository.getSkippedHeights()).toEqual([]);
  });

  test('three failed retries of the only open block skip it, the main loop stores blocks all the while', async () => {
    await refuseStats();
    mine(REFUSED);
    await blocks.$updateBlocks();

    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await OrdpoolSkippedBlocksRepository.getSkippedHeights()).toEqual([]);
      await expect(ordpoolIndexer.run()).resolves.toBeUndefined();
      mine(REFUSED + attempt);
      await expect(blocks.$updateBlocks()).resolves.toBe(1);
    }

    expect(await OrdpoolSkippedBlocksRepository.getSkippedHeights()).toEqual([REFUSED]);
    expect(await OrdpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(BASE, 10)).toEqual([]);
    expect(await storedBlocks()).toEqual([0, 1, 2, 3, 4].map((n) => hashOf(BASE + n)));
  });

  test('a reorg connects the new chain when the stats of a replaced block are refused', async () => {
    mine(REFUSED);
    await blocks.$updateBlocks();
    expect(await storedBlocks()).toEqual([hashOf(BASE), hashOf(REFUSED)]);

    await refuseStats();
    mine(REFUSED, 1, 0);
    mine(REFUSED + 1, 1);
    await expect(blocks.$updateBlocks()).resolves.toBe(1);

    expect(await storedBlocks()).toEqual([hashOf(BASE), hashOf(REFUSED, 1), hashOf(REFUSED + 1, 1)]);
    const [stale]: any[] = await DB.query('SELECT hash FROM blocks WHERE stale = 1');
    expect(stale.map((r: any) => r.hash)).toEqual([hashOf(REFUSED)]);
    const open = await OrdpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(BASE, 10);
    expect(open.map((b) => b.id)).toEqual([hashOf(REFUSED, 1)]);
  });

  test('$indexBlock returns and stores a block whose stats are refused', async () => {
    await refuseStats();
    const id = mine(REFUSED);

    await expect(blocks.$indexBlock(id)).resolves.toMatchObject({ id, height: REFUSED });

    expect(await storedBlocks()).toEqual([hashOf(BASE), id]);
  });

  test.each([
    ['before the stats', false],
    ['between the stats and the block', true],
  ])('a database that goes away %s is an error, and the block is stored once it is back', async (_when, afterStats) => {
    expect(config.DATABASE.ENABLED).toBe(true);
    const id = mine(REFUSED);
    let bringBack: (() => Promise<void>) | undefined;
    const save = OrdpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase.bind(OrdpoolBlocksRepository);
    const spy = jest.spyOn(OrdpoolBlocksRepository, 'saveBlockOrdpoolStatsInDatabase').mockImplementation(async (block) => {
      if (afterStats) { await save(block); }
      bringBack = takeDatabaseDown();
      if (!afterStats) { await save(block); }
    });

    try {
      await expect(blocks.$updateBlocks()).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    } finally {
      spy.mockRestore();
      await bringBack?.();
    }
    expect(await storedBlocks()).toEqual([hashOf(BASE)]);

    await expect(blocks.$updateBlocks()).resolves.toBe(1);
    expect(await storedBlocks()).toEqual([hashOf(BASE), id]);
    expect(await storedStats()).toEqual([hashOf(BASE), id]);
  });
});
