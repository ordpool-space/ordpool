import type { RowDataPacket } from 'mysql2';
import type { IEsploraApi } from '../api/bitcoin/esplora-api.interface';

const mockGetTxsForBlock = jest.fn();
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: { $getTxsForBlock: (...a: unknown[]) => mockGetTxsForBlock(...a) },
  bitcoinCoreApi: {},
}));

import { OrdpoolTransactionFlags } from 'ordpool-parser';
import blocks from '../api/blocks';
import { ORDPOOL_PARSER_FLAG_GENERATION } from '../api/ordpool-parser-flag-version';
import config from '../config';
import DB from '../database';
import { TransactionClassified } from '../mempool.interfaces';
import BlocksRepository from '../repositories/BlocksRepository';
import BlocksSummariesRepository from '../repositories/BlocksSummariesRepository';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

const HASH = 'ab'.repeat(32);
const HEIGHT = 900_000;

/** Captured transactions as a block, the third one a CAT-21 mint. */
function blockTxs(): IEsploraApi.Transaction[] {
  const captured: IEsploraApi.Transaction[] = structuredClone(require('../__tests__/api/test-data/transactions-random.json')).slice(0, 4);
  captured[0].vin = [{ ...captured[0].vin[0], txid: '00'.repeat(32), vout: 0xffffffff, is_coinbase: true }];
  captured[2].locktime = 21;
  return captured;
}
const storedRow = async (): Promise<RowDataPacket> => (await DB.query<RowDataPacket[]>('SELECT * FROM blocks_summaries WHERE id = ?', [HASH]))[0][0];

describe('a stored block without a summary gets one when it is read', () => {
  const before = { ...config.MEMPOOL };

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120_000);

  beforeEach(async () => {
    Object.assign(config.MEMPOOL, { ENABLED: true, NETWORK: 'mainnet', BACKEND: 'esplora', BLOCKS_SUMMARIES_INDEXING: true, INDEXING_BLOCKS_AMOUNT: -1 });
    mockGetTxsForBlock.mockReset().mockImplementation(async () => blockTxs());
    await cleanupTestData();
    await cleanupOrdpoolStats();
    await insertTestBlock({ height: HEIGHT, hash: HASH, poolId: await insertTestPool({ name: 'Unknown', slug: 'unknown' }) });
  });
  afterEach(() => { Object.assign(config.MEMPOOL, before); });
  afterAll(async () => { await cleanupTestData(); });

  test('it carries the flags of the current parser and their generation', async () => {
    await BlocksRepository.$getBlockByHash(HASH);

    const read = await storedRow();
    expect(read.version).toBe(ORDPOOL_PARSER_FLAG_GENERATION);
    const mints = (JSON.parse(read.transactions) as TransactionClassified[]).map((tx) => (BigInt(tx.flags) & OrdpoolTransactionFlags.ordpool_cat21_mint) !== 0n);
    expect(mints).toEqual([false, false, true, false]);

    // The same row as the one that is written for a new block.
    await DB.query('DELETE FROM blocks_summaries');
    await blocks.$getStrippedBlockTransactions(HASH, true, true, undefined, HEIGHT);
    expect(await storedRow()).toEqual(read);
  });

  test('it is evaluated once', async () => {
    await BlocksRepository.$getBlockByHash(HASH);
    expect(await BlocksSummariesRepository.$getSummariesBelowVersion(ORDPOOL_PARSER_FLAG_GENERATION)).toEqual([]);
    await BlocksRepository.$getBlockByHash(HASH);
    expect(await blocks.$getStrippedBlockTransactions(HASH, true)).toHaveLength(4);
    expect(mockGetTxsForBlock).toHaveBeenCalledTimes(1);
  });
});
