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
      'brc20_deploy', 'brc20_mint', 'cat21_mint', 'rune_etch', 'rune_mint', 'src20_deploy', 'src20_mint']);
    for (const row of lists) {
      expect([row.table, row.type, row.key?.startsWith('hash')]).toEqual([row.table, 'ref', true]);
    }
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
      expect(await schemaVersion()).toBe(OLD_SCHEMA_VERSION + 1);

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
        ...COLUMNS.map(([table]) => table), 'ordpool_stats_rune_mint', 'ordpool_stats_cat21_mint', 'ordpool_stats']);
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
      expect(await schemaVersion()).toBe(OLD_SCHEMA_VERSION + 1);
      expect(await collations()).toEqual(COLUMNS.map(() => 'utf8mb4_nopad_bin'));
      expect((await rowsOf('ordpool_stats_brc20_mint')).map((r) => [r.identifier, r.count])).toEqual([['Ordi', 5]]);
    }, 60000);
  });
});
