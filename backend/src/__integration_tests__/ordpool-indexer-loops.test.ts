// HACK -- Ordpool: the hourly indexer's per-block loops over the blocks table
// (chain validation, missing-block search, block-summary lookup) give the same
// answers and hand the event loop back between chunks (loop-yielder.ts).

const TIP_HEIGHT = 1029;
const hashOf = (height: number): string => height.toString(16).padStart(64, '0');

jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: { $getBlockHashTip: async () => (1029).toString(16).padStart(64, '0') },
  bitcoinCoreApi: {},
}));
jest.mock('../api/bitcoin/bitcoin-client', () => ({
  __esModule: true,
  default: { getBlockchainInfo: async () => ({ blocks: 1029, headers: 1029 }) },
}));

import DB from '../database';
import config from '../config';
import blocks from '../api/blocks';
import BlocksRepository from '../repositories/BlocksRepository';
import { LoopYielder } from '../api/_ordpool/loop-yielder';
import { setupOrdpoolTestDatabase, waitForDatabase, cleanupTestData, insertTestPool, insertTestBlock } from './test-helpers';

describe('ordpool: indexer loops over the blocks table', () => {
  let yieldSpy: jest.SpyInstance;

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown', addresses: '[]', regexes: '[]' });
    // a consecutive chain 1000..1029, each block pointing at its parent
    for (let height = 1000; height <= TIP_HEIGHT; height++) {
      await insertTestBlock({ height, hash: hashOf(height), poolId });
    }
    await DB.query(`UPDATE blocks SET previous_block_hash = LPAD(LOWER(HEX(height - 1)), 64, '0')`);

    // every iteration is due, so every iteration has to yield
    jest.spyOn(LoopYielder.prototype, 'due').mockReturnValue(true);
    yieldSpy = jest.spyOn(LoopYielder.prototype, 'yield');
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await cleanupTestData();
  });

  test('$validateChain accepts an intact chain and yields once per indexed block', async () => {
    await expect(BlocksRepository.$validateChain()).resolves.toBe(true);
    expect(yieldSpy).toHaveBeenCalledTimes(30);
  });

  test('$validateChain restores a canonical block that is marked stale and reports the divergence', async () => {
    await DB.query(`UPDATE blocks SET stale = 1 WHERE height = 1010`);

    await expect(BlocksRepository.$validateChain()).resolves.toBe(false);

    const [rows]: any[] = await DB.query(`SELECT stale FROM blocks WHERE height = 1010`);
    expect(rows.map((row: any) => row.stale)).toEqual([0]);
  });

  test('$getMissingBlocksBetweenHeights lists absent and stale heights in ascending order', async () => {
    await DB.query(`DELETE FROM blocks WHERE height IN (1005, 1017)`);
    await DB.query(`UPDATE blocks SET stale = 1 WHERE height = 1010`);

    await expect(BlocksRepository.$getMissingBlocksBetweenHeights(TIP_HEIGHT, 1000)).resolves.toEqual([1005, 1010, 1017]);
  });

  test('$generateBlocksSummariesDatabase indexes only the block without a summary and yields once per stored summary', async () => {
    for (let height = 1000; height <= TIP_HEIGHT; height++) {
      if (height !== 1007) {
        await DB.query(`INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, '[]', 1)`, [height, hashOf(height)]);
      }
    }
    const indexSummary = jest.spyOn(blocks, '$indexBlockSummary').mockResolvedValue(undefined);
    const previous = config.MEMPOOL.BLOCKS_SUMMARIES_INDEXING;
    config.MEMPOOL.BLOCKS_SUMMARIES_INDEXING = true;
    try {
      await blocks.$generateBlocksSummariesDatabase();
    } finally {
      config.MEMPOOL.BLOCKS_SUMMARIES_INDEXING = previous;
    }

    expect(indexSummary.mock.calls.map(([hash, height]) => [hash, height])).toEqual([[hashOf(1007), 1007]]);
    expect(yieldSpy).toHaveBeenCalledTimes(29);
  });
});
