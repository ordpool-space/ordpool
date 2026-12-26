import { getEmptyStats, OrdpoolStats } from 'ordpool-parser';
import DB from '../database';
import ordpoolDatabaseMigration from '../api/ordpool-database-migration';
import OrdpoolBlocksRepository, { ORDPOOL_ACTIVITY_DB_FIELDS, ORDPOOL_SATELLITE_TABLES } from '../repositories/OrdpoolBlocksRepository';
import OrdpoolSkippedBlocksRepository from '../repositories/OrdpoolSkippedBlocksRepository';
import BlocksRepository from '../repositories/BlocksRepository';
import ordpoolStatisticsApi from '../api/explorer/_ordpool/ordpool-statistics.api';
import { buildUpsertQuery } from '../api/explorer/_ordpool/ordpool-stats-daily';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

const HEIGHT = 856_500;
const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
const txid = (i: number): string => i.toString(16).padStart(64, 'e');
const OLD_SCHEMA_VERSION = 14;
const BEFORE_DEPLOY_INDEX = 15;
const SCHEMA_VERSION = 17;
const DEPLOY_TABLES = ['ordpool_stats_brc20_deploy', 'ordpool_stats_src20_deploy'];

/** One entry in each satellite table except cat21_mint, told apart by `n`. */
function statsOf(n: number, tickers: string[] = [`tk${n}`]): OrdpoolStats {
  const stats = getEmptyStats();
  stats.version = 1;
  stats.amounts.brc20Mint = n;
  stats.runes.runeMintActivity = [[`840000:${n}`, n]];
  stats.brc20.brc20MintActivity = tickers.map((t) => [t, n]);
  stats.src20.src20MintActivity = tickers.map((t) => [t, n]);
  stats.runes.runeEtchAttempts = [{ txId: txid(n), runeId: `${HEIGHT}:${n}`, turbo: false } as OrdpoolStats['runes']['runeEtchAttempts'][number]];
  stats.brc20.brc20DeployAttempts = tickers.map((ticker) => ({ txId: txid(n), ticker, maxSupply: '21', mintLimit: '1', decimals: '8' }));
  stats.src20.src20DeployAttempts = tickers.map((ticker) => ({ txId: txid(n), ticker, maxSupply: '21', mintLimit: '1', decimals: '8' }));
  stats.atomicals.atomicalOps = [{ txId: txid(n), operation: 'ft', ticker: `at${n}` }] as OrdpoolStats['atomicals']['atomicalOps'];
  stats.counterparty.counterpartyMessages = [{ txId: txid(n), messageType: 'mpma', messageTypeId: n }] as OrdpoolStats['counterparty']['counterpartyMessages'];
  return stats;
}

const catOf = (firstOwner: string): NonNullable<OrdpoolStats['cat21']['cat21MintActivity']>[number] => ({
  transactionId: txid(1), blockId: hashOf(HEIGHT), blockHeight: HEIGHT, txIndex: 1, number: undefined, sat: undefined,
  feeRate: 1, blockTime: 1_700_000_000, fee: 100, size: 100, weight: 400, value: 546, firstOwner,
  traits: {
    genesis: false, catColors: ['#ffffff'], gender: 'Male', designIndex: 1, designPose: 'Standing', designExpression: 'Smile',
    designPattern: 'Solid', designFacing: 'Left', laserEyes: 'None', background: 'Orange', backgroundColors: ['#ff9900'],
    crown: 'None', glasses: 'None', glassesColors: [],
  },
});

const save = (height: number, ordpoolStats: OrdpoolStats): Promise<void> =>
  OrdpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase({ id: hashOf(height), height, extras: { ordpoolStats } });

const rowsOf = async (table: string, height = HEIGHT): Promise<Record<string, unknown>[]> => {
  const [rows] = await DB.query(`SELECT * FROM ${table} WHERE hash = ? ${table === 'ordpool_stats' ? '' : 'ORDER BY id'}`, [hashOf(height)]);
  return (rows as Record<string, unknown>[]).map(({ id: _id, ...row }) => row);
};
const everything = async (height = HEIGHT): Promise<Record<string, unknown[]>> =>
  Object.fromEntries(await Promise.all(['ordpool_stats', ...ORDPOOL_SATELLITE_TABLES].map(async (t) => [t, await rowsOf(t, height)])));

/** What `everything` returns for a block, as another block with the same stats has it. */
const ofBlock = (state: Record<string, unknown[]>, height: number): Record<string, unknown[]> =>
  Object.fromEntries(Object.entries(state).map(([table, rows]) => [table, (rows as Record<string, unknown>[]).map((row) => ({ ...row, hash: hashOf(height), height }))]));

/** Empties every table a block is written to, faster than TRUNCATE, which rebuilds the table file. */
async function emptyBlockTables(): Promise<void> {
  for (const table of ['ordpool_stats', ...ORDPOOL_SATELLITE_TABLES]) {
    await DB.query(`DELETE FROM ${table}`);
    const [rows] = await DB.query(`SELECT COUNT(*) AS n FROM ${table}`);
    expect([table, Number((rows as { n: number }[])[0].n)]).toEqual([table, 0]);
  }
}

async function storeBlockWithFees(fee: number): Promise<void> {
  await cleanupTestData();
  const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
  await insertTestBlock({ height: HEIGHT, hash: hashOf(HEIGHT), poolId });
  const stats = statsOf(3, []);
  for (const field of Object.keys(stats.fees) as (keyof OrdpoolStats['fees'])[]) {
    stats.fees[field] = fee;
  }
  await save(HEIGHT, stats);
}

/** The ten fees as the API answers them: in the block, and in each chart, live and from the daily table. */
async function feeAnswers(): Promise<{ block: Record<string, unknown>; charts: { plan: string; fees: Record<string, unknown> }[] }> {
  const block = await BlocksRepository.$getBlockByHash(hashOf(HEIGHT));
  await DB.query('DELETE FROM ordpool_stats_daily');
  await DB.query(buildUpsertQuery(1, ''));
  const charts: { plan: string; fees: Record<string, unknown> }[] = [];
  for (const type of ['fees', 'inscription-type-fees'] as const) {
    const plan = ordpoolStatisticsApi.planOrdpoolStatistics(type, '1w', 'day');
    if (plan.kind !== 'rollup') { throw new Error(`${type} is not read from the daily table`); }
    for (const [kind, sql] of [['live', plan.liveSql], ['rollup', plan.sql]]) {
      const [row, ...more] = await ordpoolStatisticsApi.runQuery(sql) as Record<string, unknown>[];
      expect(more).toEqual([]);
      charts.push({ plan: `${type} ${kind}`, fees: Object.fromEntries(Object.entries(row).filter(([key]) => key.startsWith('fees'))) });
    }
  }
  return { block: { ...block?.extras.ordpoolStats?.fees }, charts };
}

type Deploy = OrdpoolStats['brc20']['brc20DeployAttempts'][number];
const deploy = (terms: Partial<Deploy>): Deploy => ({ txId: txid(1), ticker: 'abcd', maxSupply: '21000000', mintLimit: '1000', decimals: '8', ...terms });

function statsWithDeploys(deploys: Deploy[]): OrdpoolStats {
  const stats = statsOf(3);
  stats.amounts.brc20Deploy = stats.amounts.src20Deploy = deploys.length;
  stats.brc20.brc20DeployAttempts = deploys;
  stats.src20.src20DeployAttempts = deploys as OrdpoolStats['src20']['src20DeployAttempts'];
  return stats;
}

/** The deploy lists of the block at HEIGHT and the names of its incomplete lists, as the API returns them. */
async function readDeploys(): Promise<{ brc20: unknown; src20: unknown; incomplete: unknown }> {
  const stats = (await BlocksRepository.$getBlockByHash(hashOf(HEIGHT)))?.extras.ordpoolStats as OrdpoolStats & { incompleteLists?: string[] };
  return { brc20: stats.brc20.brc20DeployAttempts, src20: stats.src20.src20DeployAttempts, incomplete: stats.incompleteLists };
}

async function insertBlock(): Promise<void> {
  await cleanupTestData();
  await insertTestBlock({ height: HEIGHT, hash: hashOf(HEIGHT), poolId: await insertTestPool({ name: 'Unknown', slug: 'unknown' }) });
}

/** The deploy tables as schema version 15 has them. */
async function withoutDeployIndex(): Promise<void> {
  for (const table of DEPLOY_TABLES) {
    await DB.query(`ALTER TABLE ${table} DROP KEY hash_deploy, DROP COLUMN deploy_index, DROP COLUMN terms_cut, ADD UNIQUE KEY hash (hash, ticker, txid)`);
  }
}

/** The unique key of each deploy table with its columns. */
async function deployKeys(): Promise<string[]> {
  const [rows] = await DB.query(
    `SELECT CONCAT(INDEX_NAME, '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS uniqueKey FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'
      GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`, [DEPLOY_TABLES]);
  return (rows as { uniqueKey: string }[]).map((r) => r.uniqueKey);
}

describe('writing the ordpool stats of a block', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);
  beforeEach(cleanupOrdpoolStats);
  afterAll(async () => {
    await cleanupOrdpoolStats();
    await DB.query('DELETE FROM ordpool_stats_daily');
    await cleanupTestData();
  });

  test('ORDPOOL_SATELLITE_TABLES names every table with rows per block', async () => {
    const [rows] = await DB.query(
      `SELECT TABLE_NAME AS name FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'ordpool\\_stats\\_%' AND COLUMN_NAME = 'hash' AND TABLE_NAME <> 'ordpool_stats_skipped'`);
    expect((rows as { name: string }[]).map((r) => r.name).sort()).toEqual([...ORDPOOL_SATELLITE_TABLES].sort());
  });

  test('a second write replaces the block as a whole, entries that are gone disappear', async () => {
    await save(HEIGHT, statsOf(7));
    const fresh = await everything();
    await cleanupOrdpoolStats();

    await save(HEIGHT, statsOf(3, ['aaaa', 'bbbb', 'cccc']));
    await save(HEIGHT + 1, statsOf(3));
    const neighbour = await everything(HEIGHT + 1);
    await save(HEIGHT, statsOf(7));

    expect(await everything()).toEqual(fresh);
    expect(await everything(HEIGHT + 1)).toEqual(neighbour);
    for (const table of ORDPOOL_SATELLITE_TABLES.filter((t) => t !== 'ordpool_stats_cat21_mint')) {
      expect([table, fresh[table].length]).toEqual([table, 1]);
    }
  });

  test('a write that fails in the last table leaves the block as it was', async () => {
    await save(HEIGHT, statsOf(3));
    const before = await everything();
    const broken = statsOf(7);
    broken.counterparty.counterpartyMessages[0].messageTypeId = null as unknown as number;
    await expect(save(HEIGHT, broken)).rejects.toThrow(/message_type_id/);
    expect(await everything()).toEqual(before);

    await expect(save(HEIGHT + 1, broken)).rejects.toThrow(/message_type_id/);
    expect(Object.values(await everything(HEIGHT + 1)).flat()).toEqual([]);
  });

  test('spellings that differ only in case, accent, a trailing space or an emoji variant keep their own rows', async () => {
    const tickers = ['ordi', 'ordi ', 'órdi', '\u2764', '\u2764\ufe0f', '👍', '👍🏽'];
    await save(HEIGHT, statsOf(3, tickers));
    for (const table of ['ordpool_stats_brc20_mint', 'ordpool_stats_src20_mint']) {
      expect((await rowsOf(table)).map((r) => [r.identifier, r.ticker_key])).toEqual(tickers.map((t) => [t, t]));
    }
    const spellings = ['ordi', 'ORDI', 'ordi ', '\u2764', '\u2764\ufe0f', '👍', '👍🏽'];
    const stats = statsOf(4);
    stats.brc20.brc20DeployAttempts = spellings.map((ticker) => ({ txId: txid(1), ticker, maxSupply: '21', mintLimit: '1', decimals: '8' }));
    stats.src20.src20DeployAttempts = spellings.map((ticker) => ({ txId: txid(1), ticker, maxSupply: '21', mintLimit: '1', decimals: '8' }));
    stats.atomicals.atomicalOps = spellings.map((ticker, i) => ({ txId: txid(i), operation: 'ft', ticker })) as OrdpoolStats['atomicals']['atomicalOps'];
    await save(HEIGHT, stats);
    for (const table of ['ordpool_stats_atomical_op', 'ordpool_stats_brc20_deploy', 'ordpool_stats_src20_deploy']) {
      expect((await rowsOf(table)).map((r) => r.ticker)).toEqual(spellings);
    }
  });

  test.each([['different counts', 7, 3], ['the same count', 5, 5]])('"abcd" and "abcd " come out of the block as the two tickers they are, with %s', async (_name, plain, spaced) => {
    await cleanupTestData();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await insertTestBlock({ height: HEIGHT, hash: hashOf(HEIGHT), poolId });
    const stats = statsOf(3);
    const deploys = ['abcd', 'abcd '].map((ticker) => ({ txId: txid(1), ticker, maxSupply: '21', mintLimit: '1', decimals: '8' }));
    for (const kind of ['brc20', 'src20'] as const) {
      stats[kind].mostActiveMint = 'abcd ';
    }
    stats.brc20.brc20MintActivity = [['abcd', plain], ['abcd ', spaced]];
    stats.src20.src20MintActivity = [['abcd', plain], ['abcd ', spaced]];
    stats.brc20.brc20DeployAttempts = deploys;
    stats.src20.src20DeployAttempts = deploys;
    await save(HEIGHT, stats);

    for (const table of ['ordpool_stats_brc20_mint', 'ordpool_stats_src20_mint']) {
      expect((await rowsOf(table)).map((r) => [r.identifier, r.count])).toEqual([['abcd', plain], ['abcd ', spaced]]);
    }
    const read = JSON.parse(JSON.stringify((await BlocksRepository.$getBlockByHash(hashOf(HEIGHT)))?.extras.ordpoolStats)) as OrdpoolStats;
    expect(read.brc20.brc20MintActivity).toEqual([['abcd', plain], ['abcd ', spaced]]);
    expect(read.src20.src20MintActivity).toEqual([['abcd', plain], ['abcd ', spaced]]);
    expect(read.brc20.brc20DeployAttempts?.map((d) => d.ticker)).toEqual(['abcd', 'abcd ']);
    expect(read.src20.src20DeployAttempts?.map((d) => d.ticker)).toEqual(['abcd', 'abcd ']);
    expect([read.brc20.mostActiveMint, read.src20.mostActiveMint]).toEqual(['abcd ', 'abcd ']);
  });

  test.each(['brc20', 'src20'] as const)('%s: two rows for one token are refused, the block stays as it was', async (kind) => {
    await save(HEIGHT, statsOf(3));
    const before = await everything();
    const twice = statsOf(7);
    if (kind === 'brc20') {
      twice.brc20.brc20MintActivity = [['ordi', 1], ['ORDI', 2]];
    } else {
      twice.src20.src20MintActivity = [['ordi', 1], ['ORDI', 2]];
    }
    await expect(save(HEIGHT, twice)).rejects.toMatchObject({ errno: 1062 });
    expect(await everything()).toEqual(before);
  });

  test('the key of a token fits its column for the longest identifier', async () => {
    await save(HEIGHT, statsOf(3, ['🏩'.repeat(20), 'Ü'.repeat(20)]));
    expect((await rowsOf('ordpool_stats_brc20_mint')).map((r) => r.ticker_key)).toEqual(['🏩'.repeat(20), 'ü'.repeat(20)]);
  });

  test('two rune ids that share their first 20 characters keep their own rows, the longest one whole', async () => {
    const ids = ['18446744073709551615:4294967295', '18446744073709551615:4294967294'];
    const stats = statsOf(3);
    stats.runes.runeMintActivity = [[ids[0], 2], [ids[1], 1]];
    stats.runes.mostActiveMint = ids[0];
    stats.runes.mostActiveNonUncommonMint = ids[1];
    await save(HEIGHT, stats);

    expect((await rowsOf('ordpool_stats_rune_mint')).map((r) => [r.identifier, r.count])).toEqual([[ids[0], 2], [ids[1], 1]]);
    expect((await rowsOf('ordpool_stats'))[0]).toMatchObject({ runes_most_active_mint: ids[0], runes_most_active_non_uncommon_mint: ids[1] });
  });

  test('a cat that belongs to an address of 74 characters is stored with the whole address', async () => {
    const owner = 'bc1z' + 'q'.repeat(70);
    const stats = statsOf(3);
    stats.cat21.cat21MintActivity = [catOf(owner)];
    await save(HEIGHT, stats);
    expect((await rowsOf('ordpool_stats_cat21_mint')).map((r) => r.first_owner)).toEqual([owner]);
  });

  test('every fee column holds all bitcoin there can be', async () => {
    const ALL_SATS = 2_100_000_000_000_000;
    const stats = statsOf(3);
    for (const fee of Object.keys(stats.fees) as (keyof OrdpoolStats['fees'])[]) {
      stats.fees[fee] = ALL_SATS;
    }
    await save(HEIGHT, stats);
    const fees = Object.entries((await rowsOf('ordpool_stats'))[0]).filter(([column]) => column.startsWith('fees_'));
    expect(fees).toHaveLength(10);
    expect(fees.map(([column, value]) => [column, Number(value)])).toEqual(fees.map(([column]) => [column, ALL_SATS]));
  });

  test('fees above 42.9 BTC come out of the block and out of every fee chart as they went in', async () => {
    const fee = 5_000_000_000;
    await storeBlockWithFees(fee);
    const { block, charts } = await feeAnswers();
    expect(Object.values(block)).toEqual(Array(10).fill(fee));
    expect(charts.map((c) => c.plan)).toEqual(expect.arrayContaining(['fees live', 'fees rollup', 'inscription-type-fees live', 'inscription-type-fees rollup']));
    for (const { plan, fees } of charts) {
      expect([plan, ...Object.values(fees).map(Number)]).toEqual([plan, ...Object.values(fees).map(() => fee)]);
      expect(Object.keys(fees)).toHaveLength(plan.startsWith('fees') ? 7 : 3);
    }
  });

  test('two writers of the same block leave exactly one of the two states', async () => {
    await save(HEIGHT, statsOf(3));
    const three = await everything();
    await save(HEIGHT, statsOf(7));
    const seven = await everything();
    for (let round = 0; round < 10; round++) {
      await Promise.all([save(HEIGHT, statsOf(3)), save(HEIGHT, statsOf(7))]);
      expect([three, seven]).toContainEqual(await everything());
    }
  });

  test('two writers of a block that is not stored yet leave exactly one of the two states', async () => {
    await save(HEIGHT, statsOf(3));
    const three = await everything();
    await save(HEIGHT, statsOf(7));
    const seven = await everything();
    await cleanupOrdpoolStats();
    for (let round = 1; round <= 10; round++) {
      // Every round has a block no table has ever held: a deleted row leaves a mark in the index
      // until it is purged, and a writer that meets the mark locks otherwise than one that meets none.
      const height = HEIGHT + round;
      await Promise.all([save(height, statsOf(3)), save(height, statsOf(7))]);
      const stored = await everything(height);
      expect([three, seven].map((state) => ofBlock(state, height))).toContainEqual(stored);
      await emptyBlockTables();
    }
  });

  test('two transactions that lock each other out both finish, the one MariaDB undid runs again from the start', async () => {
    const [here, there] = [HEIGHT, HEIGHT + 1];
    await save(here, statsOf(1));
    await save(there, statsOf(1));
    let holding = 0;
    let bothHold: () => void;
    const both = new Promise<void>((resolve) => { bothHold = resolve; });
    let runs = 0;
    const addInOrder = (heights: number[], amount: number): Promise<void> => DB.$transaction(async (query) => {
      runs++;
      const add = (height: number): Promise<unknown> =>
        query('UPDATE ordpool_stats SET amounts_brc20_mint = amounts_brc20_mint + ? WHERE hash = ?', [amount, hashOf(height)]);
      await add(heights[0]);
      if (++holding === 2) { bothHold(); }
      await both;
      await add(heights[1]);
    });
    await Promise.all([addInOrder([here, there], 10), addInOrder([there, here], 100)]);
    expect(runs).toBe(3);
    for (const height of [here, there]) {
      expect((await rowsOf('ordpool_stats', height)).map((r) => r.amounts_brc20_mint)).toEqual([111]);
    }
  });

  test.each([[1213, 3], [1205, 1]])('a transaction that keeps failing with error %p runs %p times and then says so', async (errno, times) => {
    const work = jest.fn().mockRejectedValue(Object.assign(new Error('refused'), { errno }));
    await expect(DB.$transaction(work)).rejects.toMatchObject({ errno });
    expect(work).toHaveBeenCalledTimes(times);
  });

  test('new blocks written at the same time as a block is rewritten all arrive', async () => {
    await save(HEIGHT, statsOf(3));
    await Promise.all(Array.from({ length: 9 }, (_, i) => save(HEIGHT + i, statsOf(i + 1))));
    for (let i = 0; i < 9; i++) {
      expect((await rowsOf('ordpool_stats_counterparty', HEIGHT + i)).map((r) => r.message_type_id)).toEqual([i + 1]);
    }
  });

  test('the lists of a block are read through the index on its hash', async () => {
    for (let i = 0; i < 40; i++) {
      await save(HEIGHT + i, statsOf(i + 1));
    }
    const [plan] = await DB.query(
      `EXPLAIN SELECT ${ORDPOOL_ACTIVITY_DB_FIELDS} FROM (SELECT ? AS hash) blocks`, [hashOf(HEIGHT)]);
    const lists = (plan as { table: string; type: string; key: string | null }[]).filter((r) => /_(mint|etch|deploy)$/.test(r.table ?? ''));
    expect(lists.map((r) => r.table).sort()).toEqual([
      'brc20_deploy', 'brc20_deploy', 'brc20_mint', 'cat21_mint', 'rune_etch', 'rune_mint', 'src20_deploy', 'src20_deploy', 'src20_mint']);
    for (const row of lists) {
      expect([row.table, row.type, row.key?.startsWith('hash')]).toEqual([row.table, 'ref', true]);
    }
  });

  describe('the deploys of a block', () => {
    beforeEach(insertBlock);

    test('two deploys of one ticker in one transaction both come back, in their order', async () => {
      const deploys = [deploy({ maxSupply: '21000000' }), deploy({ maxSupply: '5', mintLimit: '1', decimals: '0' }), deploy({ txId: txid(2) })];
      await save(HEIGHT, statsWithDeploys(deploys));
      for (const table of DEPLOY_TABLES) {
        expect((await rowsOf(table)).map((r) => [r.txid, r.deploy_index, r.max_supply])).toEqual([[txid(1), 0, '21000000'], [txid(1), 1, '5'], [txid(2), 0, '21000000']]);
      }
      expect(await readDeploys()).toEqual({ brc20: deploys, src20: deploys, incomplete: undefined });
    });

    test('two deploys that are the same in every field both come back', async () => {
      const deploys = [deploy({}), deploy({})];
      await save(HEIGHT, statsWithDeploys(deploys));
      expect(await readDeploys()).toEqual({ brc20: deploys, src20: deploys, incomplete: undefined });
    });

    test('zeros in front of a number are not stored, everything else is', async () => {
      const long = '0'.repeat(45);
      const inscribed: [string, string, string][] = [
        [`${long}21000000`, `${long}1000`, '000018'],
        ['000', '00.50', '0'],
        ['0', '10', '00'],
        ['0.000', '100.', '8'],
        ['ERROR', '0x10', ''],
      ];
      await save(HEIGHT, statsWithDeploys(inscribed.map(([maxSupply, mintLimit, decimals], i) => deploy({ txId: txid(i), maxSupply, mintLimit, decimals }))));
      for (const table of DEPLOY_TABLES) {
        expect((await rowsOf(table)).map((r) => [r.max_supply, r.mint_limit, r.decimals, r.terms_cut])).toEqual([
          ['21000000', '1000', '18', 0], ['0', '0.50', '0', 0], ['0', '10', '0', 0], ['0.000', '100.', '8', 0], ['ERROR', '0x10', '', 0]]);
      }
      expect((await readDeploys()).incomplete).toBeUndefined();
    });

    test('terms that are missing stay apart from terms that are empty', async () => {
      const stats = statsWithDeploys([deploy({ txId: txid(1), decimals: undefined }), deploy({ txId: txid(2), decimals: '' })]);
      stats.brc20.brc20DeployAttempts = [deploy({ txId: txid(1), mintLimit: undefined }), deploy({ txId: txid(2), mintLimit: '' })];
      await save(HEIGHT, stats);
      expect((await rowsOf('ordpool_stats_brc20_deploy')).map((r) => r.mint_limit)).toEqual([null, '']);
      expect((await rowsOf('ordpool_stats_src20_deploy')).map((r) => r.decimals)).toEqual([null, '']);
    });

    test.each(['brc20', 'src20'] as const)('%s: a list with terms longer than their column is named as incomplete, the other one is not', async (kind) => {
      const fits = `1.${'3'.repeat(48)}`;
      const other = [deploy({})];
      const stats = statsWithDeploys(other);
      const deploys = [deploy({ txId: txid(1), maxSupply: fits, decimals: '00012' }), deploy({ txId: txid(2), maxSupply: `${fits}3` })];
      stats[kind][`${kind}DeployAttempts` as 'brc20DeployAttempts'] = deploys;
      await save(HEIGHT, stats);
      expect((await rowsOf(`ordpool_stats_${kind}_deploy`)).map((r) => [r.max_supply, r.decimals, r.terms_cut])).toEqual([[fits, '12', 0], [fits, '8', 1]]);
      const read = await readDeploys();
      expect(read.incomplete).toEqual([`${kind}DeployAttempts`]);
      expect(read[kind]).toHaveLength(2);
      expect(read[kind === 'brc20' ? 'src20' : 'brc20']).toEqual(other);
    });

    test('terms are measured in characters, as their column does, and never cut inside one', async () => {
      const fits = '🏩'.repeat(50);
      await save(HEIGHT, statsWithDeploys([
        deploy({ txId: txid(1), maxSupply: fits, decimals: '🏩'.repeat(5) }),
        deploy({ txId: txid(2), maxSupply: `x${fits}`, decimals: '8' }),
      ]));
      for (const table of DEPLOY_TABLES) {
        expect((await rowsOf(table)).map((r) => [r.max_supply, r.decimals, r.terms_cut])).toEqual([
          [fits, '🏩'.repeat(5), 0], [`x${'🏩'.repeat(49)}`, '8', 1]]);
      }
    });

    test('250 deploys are written in three statements per table and come back in their order', async () => {
      const deploys = Array.from({ length: 250 }, (_, i) => deploy({ txId: txid(i % 7), ticker: `t${i % 3}`, maxSupply: String(i + 1) }));
      const statements: string[] = [];
      await DB.$transaction((query) => OrdpoolBlocksRepository.writeBlockOrdpoolStats(
        ((sql: string, params: unknown[]) => { statements.push(sql); return query(sql, params as never); }) as typeof query, hashOf(HEIGHT), HEIGHT, statsWithDeploys(deploys)));
      for (const table of DEPLOY_TABLES) {
        expect([table, statements.filter((sql) => sql.includes(`INSERT INTO ${table}`)).length]).toEqual([table, 3]);
      }
      expect(await readDeploys()).toEqual({ brc20: deploys, src20: deploys, incomplete: undefined });
    });
  });

  describe('a database of the schema version before deploy_index', () => {
    const migrate = (): Promise<void> => ordpoolDatabaseMigration.$initializeOrMigrateDatabase();
    const BEFORE = ['hash(hash,ticker,txid)', 'hash(hash,ticker,txid)'];
    const AFTER = ['hash_deploy(hash,ticker,txid,deploy_index)', 'hash_deploy(hash,ticker,txid,deploy_index)'];
    async function schemaVersion(): Promise<number> {
      const [rows] = await DB.query(`SELECT number FROM state WHERE name = 'ordpool_schema_version'`);
      return (rows as { number: number }[])[0].number;
    }
    /** The statement schema version 15 writes a deploy with. */
    async function insertAsBefore(terms: Partial<Deploy>): Promise<void> {
      const { txId, ticker, maxSupply, mintLimit, decimals } = deploy(terms);
      for (const table of DEPLOY_TABLES) {
        await DB.query(
          `INSERT INTO ${table} (hash, height, txid, ticker, max_supply, mint_limit, decimals) VALUES (?, ?, ?, LEFT(?, 20), LEFT(?, 50), LEFT(?, 50), LEFT(?, 5))
           ON DUPLICATE KEY UPDATE max_supply = VALUES(max_supply), mint_limit = VALUES(mint_limit), decimals = VALUES(decimals)`,
          [hashOf(HEIGHT), HEIGHT, txId, ticker, maxSupply, mintLimit, decimals]);
      }
    }

    const save15 = (height: number, version: number): Promise<unknown> =>
      DB.query('INSERT INTO ordpool_stats (hash, height, analyser_version) VALUES (?, ?, ?)', [hashOf(height), height, version]);

    beforeEach(async () => {
      await insertBlock();
      await save15(HEIGHT, 1);
      await withoutDeployIndex();
      await DB.query(`UPDATE state SET number = ${BEFORE_DEPLOY_INDEX} WHERE name = 'ordpool_schema_version'`);
      expect(await deployKeys()).toEqual(BEFORE);
    });
    afterEach(migrate);

    test('keeps its deploys through the migration, and the statements of that version still write and read after it', async () => {
      await insertAsBefore({ maxSupply: '1' });
      await migrate();
      expect([await deployKeys(), await schemaVersion()]).toEqual([AFTER, SCHEMA_VERSION]);
      expect(await readDeploys()).toEqual({ brc20: [deploy({ maxSupply: '1' })], src20: [deploy({ maxSupply: '1' })], incomplete: undefined });

      // A second deploy of the ticker in the transaction takes the place of the first, no error.
      await insertAsBefore({ maxSupply: '2' });
      await insertAsBefore({ maxSupply: '3', ticker: 'ABCD' });
      for (const table of DEPLOY_TABLES) {
        expect((await rowsOf(table)).map((r) => [r.ticker, r.max_supply, r.deploy_index, r.terms_cut])).toEqual([['abcd', '2', 0, 0], ['ABCD', '3', 0, 0]]);
        const [rows] = await DB.query(`SELECT GROUP_CONCAT(DISTINCT CONCAT(ticker, '|', max_supply) ORDER BY id ASC) AS list FROM ${table} WHERE hash = ?`, [hashOf(HEIGHT)]);
        expect((rows as { list: string }[])[0].list).toBe('abcd|2,ABCD|3');
      }
    });

    test('marks the blocks of version 2 for the recalculation, once, and changes nothing else', async () => {
      await save15(HEIGHT + 1, 0);
      await save15(HEIGHT + 2, 2);
      await insertAsBefore({});
      await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 2)', [HEIGHT + 2, hashOf(HEIGHT + 2), '[]']);
      const stats = async (): Promise<Record<string, unknown>[]> => (await DB.query('SELECT * FROM ordpool_stats ORDER BY height'))[0] as Record<string, unknown>[];
      const summaries = async (): Promise<unknown> => (await DB.query('SELECT * FROM blocks_summaries'))[0];
      const [before, summariesBefore] = [await stats(), await summaries()];
      expect(before.map((r) => r.analyser_version)).toEqual([1, 0, 2]);

      const spy = jest.spyOn(DB, 'query');
      await migrate();
      const statements = spy.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.sql)).filter((sql) => /^(ALTER TABLE|UPDATE ordpool_stats)/.test(sql));
      spy.mockRestore();
      expect(statements.map((sql) => sql.split(' ')[0])).toEqual(['ALTER', 'ALTER', 'UPDATE', 'ALTER']);
      expect(statements[3]).toMatch(/^ALTER TABLE blocks /);
      expect(await stats()).toEqual(before.map((r) => ({ ...r, analyser_version: r.analyser_version === 2 ? 1 : r.analyser_version })));
      expect(await summaries()).toEqual(summariesBefore);

      // A block written from now on keeps its version, also through the next start.
      await save(HEIGHT + 3, { ...statsOf(3), version: 2 });
      const after = await stats();
      await migrate();
      expect(await stats()).toEqual(after);
      expect(after.map((r) => r.analyser_version)).toEqual([1, 0, 1, 2]);
    });

    test('changes each table in one statement that leaves it readable and writable, and a second run changes nothing', async () => {
      const spy = jest.spyOn(DB, 'query');
      await migrate();
      const alters = spy.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.sql)).filter((sql) => /ALTER TABLE/i.test(sql));
      spy.mockRestore();
      expect(alters.splice(2).map((sql) => sql.split(' ')[2])).toEqual(['blocks']);
      expect(alters.map((sql) => /^ALTER TABLE (\w+) WAIT 10\s[^;]*ADD UNIQUE KEY[^;]*DROP KEY[^;]*LOCK=NONE;$/.exec(sql)?.[1])).toEqual(DEPLOY_TABLES);
      await DB.query(`UPDATE state SET number = ${BEFORE_DEPLOY_INDEX} WHERE name = 'ordpool_schema_version'`);
      await migrate();
      expect([await deployKeys(), await schemaVersion()]).toEqual([AFTER, SCHEMA_VERSION]);
    });

    test('the schema version only rises once both tables are done', async () => {
      const holder = await (await DB.getPool()).getConnection();
      try {
        await holder.beginTransaction();
        await holder.query('SELECT COUNT(*) FROM ordpool_stats_src20_deploy');
        await expect(migrate()).rejects.toThrow(/Lock wait timeout exceeded/);
      } finally {
        await holder.rollback();
        holder.release();
      }
      expect([await deployKeys(), await schemaVersion()]).toEqual([[AFTER[0], BEFORE[1]], BEFORE_DEPLOY_INDEX]);
      await migrate();
      expect([await deployKeys(), await schemaVersion()]).toEqual([AFTER, SCHEMA_VERSION]);
    }, 60000);
  });

  describe('a database of the schema version before ticker_key', () => {
    const COLUMNS: [string, string, string][] = [
      ['ordpool_stats_brc20_mint', 'identifier', 'VARCHAR(20)'],
      ['ordpool_stats_src20_mint', 'identifier', 'VARCHAR(20)'],
      ['ordpool_stats_brc20_deploy', 'ticker', 'VARCHAR(20)'],
      ['ordpool_stats_src20_deploy', 'ticker', 'VARCHAR(20)'],
      ['ordpool_stats_atomical_op', 'ticker', 'VARCHAR(40)'],
    ];
    /** The columns the migration widens: table, the types before, the types after. */
    const FEES = ['rune_mints', 'non_uncommon_rune_mints', 'brc20_mints', 'src20_mints', 'cat21_mints', 'atomicals',
      'inscription_mints', 'inscription_image_mints', 'inscription_text_mints', 'inscription_json_mints'].map((fee) => `fees_${fee}`);
    const RUNE_IDS = ['runes_most_active_mint', 'runes_most_active_non_uncommon_mint'];
    const WIDENED: [string, string[], string, string][] = [
      ['ordpool_stats_rune_mint', ['identifier'], 'varchar(20)', 'varchar(31)'],
      ['ordpool_stats_cat21_mint', ['first_owner'], 'varchar(64)', 'varchar(90)'],
      ['ordpool_stats', RUNE_IDS, 'varchar(20)', 'varchar(31)'],
      ['ordpool_stats', FEES, 'int(10) unsigned', 'bigint(20) unsigned'],
    ];
    const ASCII = 'CHARACTER SET ascii COLLATE ascii_bin';
    async function columnTypes(): Promise<string[]> {
      const result: string[] = [];
      for (const [table, columns] of WIDENED) {
        const [rows] = await DB.query(
          `SELECT DISTINCT COLUMN_TYPE AS type, COLLATION_NAME AS collation FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN (?)`, [table, columns]);
        result.push((rows as { type: string; collation: string | null }[]).map((r) => `${r.type} ${r.collation}`).join(', '));
      }
      return result;
    }
    const typesOf = (which: 2 | 3): string[] => {
      const collation = ['ascii_bin', 'utf8mb4_general_ci', 'ascii_bin', 'null'];
      return WIDENED.map((entry, i) => `${entry[which]} ${collation[i]}`);
    };
    const migrate = (): Promise<void> => ordpoolDatabaseMigration.$initializeOrMigrateDatabase();

    /** Each column's table with its collation, in the order the migration works through them. */
    async function collations(): Promise<string[]> {
      const result: string[] = [];
      for (const [table, column] of COLUMNS) {
        const [rows] = await DB.query(
          `SELECT COLLATION_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`, [table, column]);
        result.push((rows as { name: string }[])[0].name);
      }
      return result;
    }
    async function schemaVersion(): Promise<number> {
      const [rows] = await DB.query(`SELECT number FROM state WHERE name = 'ordpool_schema_version'`);
      return (rows as { number: number }[])[0].number;
    }
    /** The statements the version before writes a block's tickers with. */
    async function insertAsBefore(ticker: string, count: number): Promise<void> {
      for (const table of ['ordpool_stats_brc20_mint', 'ordpool_stats_src20_mint']) {
        await DB.query(
          `INSERT INTO ${table} (hash, height, identifier, count) VALUES (?, ?, LEFT(?, 20), ?) ON DUPLICATE KEY UPDATE count = VALUES(count)`,
          [hashOf(HEIGHT), HEIGHT, ticker, count]);
      }
      for (const table of ['ordpool_stats_brc20_deploy', 'ordpool_stats_src20_deploy']) {
        await DB.query(
          `INSERT INTO ${table} (hash, height, txid, ticker, max_supply, mint_limit, decimals) VALUES (?, ?, ?, LEFT(?, 20), LEFT(?, 50), LEFT(?, 50), LEFT(?, 5))
           ON DUPLICATE KEY UPDATE max_supply = VALUES(max_supply), mint_limit = VALUES(mint_limit), decimals = VALUES(decimals)`,
          [hashOf(HEIGHT), HEIGHT, txid(1), ticker, String(count), '1', '8']);
      }
      await DB.query(
        `INSERT INTO ordpool_stats_atomical_op (hash, height, txid, operation, ticker) VALUES (?, ?, ?, ?, LEFT(?, 40)) ON DUPLICATE KEY UPDATE ticker = VALUES(ticker)`,
        [hashOf(HEIGHT), HEIGHT, txid(1), 'ft', ticker]);
    }

    beforeEach(async () => {
      await withoutDeployIndex();
      for (const [table, column, type] of COLUMNS) {
        await DB.query(`ALTER TABLE ${table} ${column === 'identifier' ? 'DROP INDEX hash_ticker_key, DROP COLUMN ticker_key, ' : ''}
          MODIFY COLUMN ${column} ${type} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci ${table === 'ordpool_stats_atomical_op' ? 'DEFAULT NULL' : 'NOT NULL'}`);
      }
      await DB.query(`ALTER TABLE ordpool_stats_rune_mint MODIFY COLUMN identifier VARCHAR(20) ${ASCII} NOT NULL`);
      await DB.query('ALTER TABLE ordpool_stats_cat21_mint MODIFY COLUMN first_owner VARCHAR(64) NOT NULL');
      await DB.query(`ALTER TABLE ordpool_stats ${[
        ...RUNE_IDS.map((c) => `MODIFY COLUMN ${c} VARCHAR(20) ${ASCII} DEFAULT NULL`),
        ...FEES.map((c) => `MODIFY COLUMN ${c} INT UNSIGNED NOT NULL DEFAULT 0`)].join(', ')}`);
      expect(await columnTypes()).toEqual(typesOf(2));
      await DB.query(`UPDATE state SET number = ${OLD_SCHEMA_VERSION} WHERE name = 'ordpool_schema_version'`);
      expect(await collations()).toEqual(COLUMNS.map(() => 'utf8mb4_general_ci'));
    });
    afterEach(migrate);

    test('keeps its rows through the migration, and the statements of that version still write and read after it', async () => {
      await insertAsBefore('Ordi', 5);
      await migrate();
      expect(await collations()).toEqual(COLUMNS.map(() => 'utf8mb4_nopad_bin'));
      expect(await schemaVersion()).toBe(SCHEMA_VERSION);

      await insertAsBefore('pepe', 1);
      await insertAsBefore('pepe', 2);
      await insertAsBefore('PEPE', 3);
      const expected = [['Ordi', 5], ['pepe', 2], ['PEPE', 3]];
      for (const table of ['ordpool_stats_brc20_mint', 'ordpool_stats_src20_mint']) {
        expect((await rowsOf(table)).map((r) => [r.identifier, r.count, r.ticker_key])).toEqual(expected.map((e) => [...e, null]));
      }
      for (const table of ['ordpool_stats_brc20_deploy', 'ordpool_stats_src20_deploy']) {
        expect((await rowsOf(table)).map((r) => [r.ticker, Number(r.max_supply)])).toEqual(expected);
      }
      expect((await rowsOf('ordpool_stats_atomical_op')).map((r) => r.ticker)).toEqual(['PEPE']);
      const [lists] = await DB.query(`SELECT ${ORDPOOL_ACTIVITY_DB_FIELDS} FROM (SELECT ? AS hash) blocks`, [hashOf(HEIGHT)]);
      expect((lists as { brc20MintActivity: string }[])[0].brc20MintActivity).toBe('Ordi,5,PEPE,3,pepe,2');
    });

    test('widens the columns and keeps what they hold', async () => {
      await DB.query(`INSERT INTO ordpool_stats (hash, height, runes_most_active_mint, fees_rune_mints) VALUES (?, ?, '840000:3', 4294967295)`, [hashOf(HEIGHT), HEIGHT]);
      await DB.query(`INSERT INTO ordpool_stats_rune_mint (hash, height, identifier, count) VALUES (?, ?, '840000:3', 9)`, [hashOf(HEIGHT), HEIGHT]);
      await migrate();
      expect(await columnTypes()).toEqual(typesOf(3));
      expect((await rowsOf('ordpool_stats'))[0]).toMatchObject({ runes_most_active_mint: '840000:3', fees_rune_mints: 4294967295 });
      expect((await rowsOf('ordpool_stats_rune_mint')).map((r) => [r.identifier, r.count])).toEqual([['840000:3', 9]]);
    });

    test('the API answers fees with the same values and types before and after', async () => {
      // The block is written and read with the statements of this version, which name the columns of both deploy tables.
      for (const table of DEPLOY_TABLES) {
        await DB.query(`ALTER TABLE ${table} ADD COLUMN deploy_index INT UNSIGNED NOT NULL DEFAULT 0, ADD COLUMN terms_cut BOOLEAN NOT NULL DEFAULT FALSE`);
      }
      await storeBlockWithFees(4_000_000_000);
      const before = await feeAnswers();
      expect(Object.values(before.block)).toEqual(Array(10).fill(4_000_000_000));
      await migrate();
      expect(await feeAnswers()).toStrictEqual(before);
    });

    test('tries only those skipped blocks again whose values did not fit a column', async () => {
      const errors = [
        `Data too long for column 'identifier' at row 1`,
        `Out of range value for column 'fees_rune_mints' at row 1`,
        `Duplicate entry 'ab-840000:3' for key 'hash'`,
        'RPC getblock #4: timeout after 120000ms',
        'unexpected end of file',
      ];
      for (const [i, error] of errors.entries()) {
        await OrdpoolSkippedBlocksRepository.upsertSkippedBlock(i + 1, hashOf(i + 1), error);
      }
      await migrate();
      expect(await OrdpoolSkippedBlocksRepository.getSkippedHeights()).toEqual([4, 5]);
    });

    test('no statement of the migration waits longer than ten seconds for a table', async () => {
      const spy = jest.spyOn(DB, 'query');
      await migrate();
      const alters = spy.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.sql)).filter((sql) => /ALTER TABLE/i.test(sql));
      spy.mockRestore();
      expect(alters.map((sql) => /^ALTER TABLE (\w+) WAIT 10\s/.exec(sql)?.[1])).toEqual([
        ...COLUMNS.map(([table]) => table), 'ordpool_stats_rune_mint', 'ordpool_stats_cat21_mint', 'ordpool_stats', ...DEPLOY_TABLES, 'blocks']);
    });

    test('a table held by another connection ends the start with an error, the next start finishes', async () => {
      await insertAsBefore('Ordi', 5);
      const holder = await (await DB.getPool()).getConnection();
      try {
        await holder.beginTransaction();
        await holder.query('SELECT COUNT(*) FROM ordpool_stats_brc20_deploy');
        await expect(migrate()).rejects.toThrow(/Lock wait timeout exceeded/);
      } finally {
        await holder.rollback();
        holder.release();
      }
      expect(await schemaVersion()).toBe(OLD_SCHEMA_VERSION);
      expect(await collations()).toEqual([
        'utf8mb4_nopad_bin', 'utf8mb4_nopad_bin', 'utf8mb4_general_ci', 'utf8mb4_general_ci', 'utf8mb4_general_ci']);

      await migrate();
      expect(await schemaVersion()).toBe(SCHEMA_VERSION);
      expect(await collations()).toEqual(COLUMNS.map(() => 'utf8mb4_nopad_bin'));
      expect((await rowsOf('ordpool_stats_brc20_mint')).map((r) => [r.identifier, r.count])).toEqual([['Ordi', 5]]);
    }, 60000);
  });
});
