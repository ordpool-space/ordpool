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
import logger from '../logger';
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

/** The four ways a block with its activity lists leaves the database. */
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
    expect('incompleteLists' in stats).toBe(false);
  });

  test.each(READ_PATHS)('%s still comes when an entry cannot be read, with the other entries', async (_name, read) => {
    // The transaction id is not escaped, so a comma in it splits the entry: the first half has no ticker.
    await insertDeploy('ordpool_stats_brc20_deploy', { ...DEPLOYS[4], txId: 'broken,id' });
    await insertDeploy('ordpool_stats_brc20_deploy', DEPLOYS[0]);
    await insertDeploy('ordpool_stats_src20_deploy', DEPLOYS[4]);
    const warn = jest.spyOn(logger, 'warn');
    const all = await read();
    const warnings = warn.mock.calls.map(([message]) => message);
    warn.mockRestore();
    const stats = deployBlock(all).extras.ordpoolStats!;
    expect(stats.brc20.brc20DeployAttempts).toEqual([{ ...DEPLOYS[4], txId: 'id' }, DEPLOYS[0]]);
    expect(stats.src20.src20DeployAttempts).toEqual([DEPLOYS[4]]);
    expect(stats.incompleteLists).toEqual(['brc20DeployAttempts']);
    expect(all.every((b) => b.extras.ordpoolStats !== undefined)).toBe(true);
    expect(warnings).toContain(`Cannot read brc20DeployAttempts of block ${DEPLOY_HEIGHT} completely: 2 of 3 entries are readable`);
  });

  test('the block list and the pool page return every block', async () => {
    await insertDeploy('ordpool_stats_brc20_deploy', DEPLOYS[0]);
    const newestFirst = [...HEIGHTS].reverse();
    expect((await blocks.$getBlocks(TIP_HEIGHT, HEIGHTS.length)).map((b) => b.height)).toEqual(newestFirst);
    expect((await BlocksRepository.$getBlocksByPool('unknown')).map((b) => b.height)).toEqual(newestFirst);
  });

  // readActivityList recognises a cut list by its length: at most three bytes
  // below the limit, because MariaDB does not split a character.
  test('MariaDB cuts a list at group_concat_max_len, on a whole character', async () => {
    const connection = await (await DB.getPool()).getConnection();
    try {
      await connection.query('SET SESSION group_concat_max_len = 1024');
      for (const [character, bytes] of [['a', 1], ['ü', 2], ['€', 3], ['🏩', 4]] as const) {
        for (const shift of [0, 1, 2, 3]) {
          const text = 'x'.repeat(shift) + character.repeat(1024);
          const [rows] = await connection.query('SELECT GROUP_CONCAT(CONVERT(? USING utf8mb4)) AS list', [text]);
          const list = (rows as { list: string }[])[0].list;
          expect(text.startsWith(list)).toBe(true);
          expect(Buffer.byteLength(list)).toBe(shift + Math.floor((1024 - shift) / bytes) * bytes);
        }
      }
    } finally {
      connection.destroy();
    }
  });
});
