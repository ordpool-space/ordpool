// HACK -- Ordpool: max supply, mint limit and decimals of a deploy are free
// text (block 820638 carries `"max":"21,090,109.42069"`), so they can hold the
// separators of the compact lists a block is read back from. Every read path
// that shows blocks has to return them unchanged.

const TIP_HEIGHT = 820_640;

jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: {},
  bitcoinCoreApi: {},
}));
jest.mock('../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: {} }));

import DB from '../database';
import blocks from '../api/blocks';
import BlocksRepository from '../repositories/BlocksRepository';
import { BlockExtended } from '../mempool.interfaces';
import {
  cleanupOrdpoolStats,
  cleanupTestData,
  insertTestBlock,
  insertTestPool,
  setupOrdpoolTestDatabase,
  waitForDatabase,
} from './test-helpers';

const HEIGHTS = [TIP_HEIGHT - 2, TIP_HEIGHT - 1, TIP_HEIGHT];
const DEPLOY_HEIGHT = TIP_HEIGHT - 2;
const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
const txid = (i: number): string => i.toString(16).padStart(64, 'd');

// A comma, a pipe, a percent sign and text that looks like an escaped comma, in each of the three fields.
const DEPLOYS = [
  { txId: txid(1), ticker: 'ORBI', maxSupply: '21,090,109.42069', mintLimit: '1,000', decimals: '1,8' },
  { txId: txid(2), ticker: 'pipe', maxSupply: '21|000', mintLimit: '1|0', decimals: '1|8' },
  { txId: txid(3), ticker: 'perc', maxSupply: '100%', mintLimit: '5%', decimals: '8%' },
  { txId: txid(4), ticker: 'code', maxSupply: '1%2C0', mintLimit: '2%7C0', decimals: '%2C' },
  { txId: txid(5), ticker: 'ordi', maxSupply: '21000000', mintLimit: '1000', decimals: '18' },
];

async function insertDeploy(table: string, d: typeof DEPLOYS[number]): Promise<void> {
  await DB.query(
    `INSERT INTO ${table} (hash, height, txid, ticker, max_supply, mint_limit, decimals) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [hashOf(DEPLOY_HEIGHT), DEPLOY_HEIGHT, d.txId, d.ticker, d.maxSupply, d.mintLimit, d.decimals],
  );
}

/** The three ways a block with its activity lists leaves the database. */
const READ_PATHS: [string, () => Promise<BlockExtended[]>][] = [
  ['a single block by hash', async () => [(await BlocksRepository.$getBlockByHash(hashOf(DEPLOY_HEIGHT)))!]],
  ['a single block by height', async () => [(await BlocksRepository.$getBlockByHeight(DEPLOY_HEIGHT))!]],
  ['the block list', () => blocks.$getBlocks(TIP_HEIGHT, HEIGHTS.length)],
  ['the pool page', () => BlocksRepository.$getBlocksByPool('unknown')],
];

describe('the amounts of a deploy, read back from MariaDB', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    for (const height of HEIGHTS) {
      await insertTestBlock({ height, hash: hashOf(height), poolId });
      await DB.query('INSERT INTO ordpool_stats (hash, height, analyser_version) VALUES (?, ?, 1)', [hashOf(height), height]);
    }
    blocks['currentBlockHeight'] = TIP_HEIGHT;
  });

  afterAll(async () => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
  });

  const deployBlock = (read: BlockExtended[]): BlockExtended => read.find((b) => b.height === DEPLOY_HEIGHT)!;

  test.each(READ_PATHS)('%s returns separators in BRC-20 and SRC-20 amounts unchanged', async (_name, read) => {
    for (const deploy of DEPLOYS) {
      await insertDeploy('ordpool_stats_brc20_deploy', deploy);
      await insertDeploy('ordpool_stats_src20_deploy', deploy);
    }
    const stats = deployBlock(await read()).extras.ordpoolStats!;
    expect(stats.brc20.brc20DeployAttempts).toEqual(DEPLOYS);
    expect(stats.src20.src20DeployAttempts).toEqual(DEPLOYS);
  });

  test.each(READ_PATHS)('%s still comes when one list cannot be read, with that list empty', async (_name, read) => {
    // The transaction id is not escaped, so a comma in it leaves an entry without a ticker.
    await insertDeploy('ordpool_stats_brc20_deploy', { ...DEPLOYS[4], txId: 'broken,id' });
    await insertDeploy('ordpool_stats_src20_deploy', DEPLOYS[4]);
    const all = await read();
    const stats = deployBlock(all).extras.ordpoolStats!;
    expect(stats.brc20.brc20DeployAttempts).toEqual([]);
    expect(stats.src20.src20DeployAttempts).toEqual([DEPLOYS[4]]);
    expect(all.every((b) => b.extras.ordpoolStats !== undefined)).toBe(true);
  });

  test('the block list and the pool page return every block', async () => {
    await insertDeploy('ordpool_stats_brc20_deploy', DEPLOYS[0]);
    const newestFirst = [...HEIGHTS].reverse();
    expect((await blocks.$getBlocks(TIP_HEIGHT, HEIGHTS.length)).map((b) => b.height)).toEqual(newestFirst);
    expect((await BlocksRepository.$getBlocksByPool('unknown')).map((b) => b.height)).toEqual(newestFirst);
  });
});
