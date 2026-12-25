import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { RowDataPacket } from 'mysql2';
import { PoolConnection } from 'mysql2/promise';
import {
  convertVerboseBlockToSimplePlus, DigitalArtifactAnalyserService, getFirstInscriptionHeight, OrdpoolStats, OrdpoolTransactionFlags,
} from 'ordpool-parser';

import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import blocks from '../api/blocks';
import { buildUpsertQuery } from '../api/explorer/_ordpool/ordpool-stats-daily';
import ordpoolDatabaseMigration from '../api/ordpool-database-migration';
import ordpoolOtsTxidSet from '../api/ordpool-ots-txid-set';
import { ORDPOOL_PARSER_FLAG_GENERATION, RECALCULATED_FLAG_GENERATION } from '../api/ordpool-parser-flag-version';
import config from '../config';
import DB from '../database';
import { TransactionClassified, TransactionFlags } from '../mempool.interfaces';
import BlocksSummariesRepository from '../repositories/BlocksSummariesRepository';
import OrdpoolBlocksRepository, { ORDPOOL_SATELLITE_TABLES } from '../repositories/OrdpoolBlocksRepository';
import OrdpoolSkippedBlocksRepository from '../repositories/OrdpoolSkippedBlocksRepository';
import { Recalculation, RecalculationOptions, RecalculationSources } from '../tasks/_ordpool/recalculation';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

type VerboseBlock = Parameters<typeof convertVerboseBlockToSimplePlus>[0];
const TESTDATA = path.join(__dirname, '../../testdata/getblock2');
const verboseBlock = (height: number): VerboseBlock => JSON.parse(fs.readFileSync(path.join(TESTDATA, `${height}-part.json`), 'utf8'));

const FIRST = verboseBlock(867_441);
// One transaction of the first block becomes a CAT-21 mint, neither of the two blocks has one.
FIRST.tx[7].locktime = 21;
const SECOND = verboseBlock(896_246);
const OTHER = { hash: 'ab'.repeat(32), height: 867_442 };
const NEWEST = { hash: 'cd'.repeat(32), height: 981_000 };
const HEIGHTS = [FIRST.height, SECOND.height];
const DAY = '2024-10-26';
const OLD_BIT = OrdpoolTransactionFlags.ordpool_src101;

const query = async (sql: string, params: unknown[] = []): Promise<RowDataPacket[]> => (await DB.query<RowDataPacket[]>(sql, params))[0];
const statsOf = (block: VerboseBlock): Promise<OrdpoolStats> => DigitalArtifactAnalyserService.analyseTransactions(convertVerboseBlockToSimplePlus(block));

/** The statistics tables of a block as they are stored, without the running ids. */
async function statisticsOf(hash: string): Promise<Record<string, unknown[]>> {
  const tables = await Promise.all(['ordpool_stats', ...ORDPOOL_SATELLITE_TABLES].map(async (table) => {
    const rows = await query(`SELECT * FROM ${table} WHERE hash = ?`, [hash]);
    return [table, rows.map(({ id: _id, ...row }) => row)] as const;
  }));
  return Object.fromEntries(tables);
}
const summaryOf = async (hash: string): Promise<RowDataPacket> => (await query('SELECT * FROM blocks_summaries WHERE id = ?', [hash]))[0];
const storedFlags = async (hash: string): Promise<bigint[]> => (JSON.parse((await summaryOf(hash)).transactions) as TransactionClassified[]).map((tx) => BigInt(tx.flags));
const everything = async (): Promise<unknown> => Promise.all([FIRST.hash, SECOND.hash, OTHER.hash, NEWEST.hash].map(async (h) => [await statisticsOf(h), await summaryOf(h)]));

const save = (hash: string, height: number, ordpoolStats: OrdpoolStats): Promise<void> =>
  OrdpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase({ id: hash, height, extras: { ordpoolStats } });

/** The statistics of a block as another version of the parser left them: one deploy and one message type too many, no atomical. */
async function oldStatsOf(block: VerboseBlock): Promise<OrdpoolStats> {
  const stats = await statsOf(block);
  stats.version = 1;
  stats.amounts.brc20Deploy += 1;
  stats.brc20.brc20DeployAttempts.push({ txId: block.tx[1].txid, ticker: 'gone', maxSupply: '21', mintLimit: '1', decimals: '8' });
  stats.counterparty.counterpartyMessages = [{ txId: block.tx[1].txid, messageType: 'gone', messageTypeId: 99 }] as unknown as OrdpoolStats['counterparty']['counterpartyMessages'];
  stats.atomicals.atomicalOps = [];
  return stats;
}

/** A summary as the backend stores it, with mempool's own flags and one ordpool bit the parser does not set. */
const summaryTxs = (block: VerboseBlock): TransactionClassified[] => block.tx.map((tx, i) => ({
  txid: tx.txid, time: 1_700_000_000 + i, fee: 1000 + i, vsize: 141.25, value: 546 * i, rate: 7.123456789012345 + i,
  flags: (TransactionFlags.v2 | TransactionFlags.cpfp_child | OLD_BIT).toString(),
}) as TransactionClassified);

/** Everything the run asks the outside world, answered from the two files. */
function sourcesWith(changes: Partial<RecalculationSources> = {}): RecalculationSources & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    readBlock: async (hash) => structuredClone([FIRST, SECOND].find((b) => b.hash === hash) as VerboseBlock),
    newestBlock: async () => NEWEST,
    freeBytes: async () => 400e9,
    now: () => new Date('2026-12-24T12:00:00Z'),
    log: (line) => { lines.push(line); },
    ...changes,
  };
}
const optionsWith = (changes: Partial<RecalculationOptions> = {}): RecalculationOptions =>
  ({ kind: 'statistics', write: true, heights: HEIGHTS, listed: new Set([FIRST.height]), pauseMs: 0, dailyPause: { from: '22:00', to: '01:00' }, minFreeBytes: 300e9, diskPath: '/', ...changes });
const recalculate = (options: Partial<RecalculationOptions> = {}, sources = sourcesWith(), stop = new AbortController()): Promise<string> =>
  new Recalculation(optionsWith(options), sources, stop.signal).run();

const until = async (what: string, condition: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 600; i++) {
    if (await condition()) { return; }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`never happened: ${what}`);
};
/** A statement of another connection of this user that is being executed, which here means: it waits for a row. */
const isWaiting = async (start: string): Promise<boolean> =>
  (await query(`SELECT ID FROM information_schema.PROCESSLIST WHERE COMMAND = 'Query' AND TIME_MS > 200 AND LTRIM(INFO) LIKE ?`, [`${start}%`])).length > 0;

/** The server notices the end of a run's connection a moment after the run itself. */
const lockIsFree = (): Promise<void> => until('the lock is free', async () => (await query(`SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation')) AS free`))[0].free === 1);

// Every test fills the tables anew and some start a process; a busy machine needs more than the five seconds of jest for that.
jest.setTimeout(30_000);

describe('recalculating stored blocks', () => {
  let oldFirst: Record<string, unknown[]>;
  let oldSecond: Record<string, unknown[]>;
  let newFirst: Record<string, unknown[]>;
  let newSecond: Record<string, unknown[]>;

  const storeOldBlocks = async (): Promise<void> => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    for (const table of ['ordpool_stats_daily', 'ordpool_stats_atomical_op_daily', 'ordpool_stats_counterparty_daily']) { await DB.query(`DELETE FROM ${table}`); }
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    for (const [{ hash, height }, day] of [[FIRST, DAY], [OTHER, DAY], [SECOND, '2025-05-11'], [NEWEST, '2026-12-24']] as const) {
      await insertTestBlock({ height, hash, blockTimestamp: new Date(`${day}T12:00:00Z`), poolId });
    }
    for (const block of [FIRST, SECOND]) {
      await save(block.hash, block.height, await oldStatsOf(block));
      await BlocksSummariesRepository.$saveTransactions(block.height, block.hash, summaryTxs(block), ORDPOOL_PARSER_FLAG_GENERATION);
    }
    const others = await oldStatsOf(SECOND);
    for (const { hash, height } of [OTHER, NEWEST]) {
      await save(hash, height, { ...others, brc20: { ...others.brc20, brc20DeployAttempts: [] } });
      await BlocksSummariesRepository.$saveTransactions(height, hash, summaryTxs(SECOND), ORDPOOL_PARSER_FLAG_GENERATION);
    }
  };

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
    await storeOldBlocks();
    [oldFirst, oldSecond] = [await statisticsOf(FIRST.hash), await statisticsOf(SECOND.hash)];
    // What the backend itself writes for these blocks is what the recalculation has to arrive at.
    await save(FIRST.hash, FIRST.height, await statsOf(FIRST));
    await save(SECOND.hash, SECOND.height, await statsOf(SECOND));
    [newFirst, newSecond] = [await statisticsOf(FIRST.hash), await statisticsOf(SECOND.hash)];
    expect(newFirst).not.toEqual(oldFirst);
    expect(newSecond).not.toEqual(oldSecond);
    expect(newFirst.ordpool_stats_cat21_mint).toHaveLength(1);
  }, 120_000);
  beforeEach(async () => {
    ordpoolOtsTxidSet.reset();
    await storeOldBlocks();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    await DB.query('DELETE FROM ordpool_stats_daily');
  });

  describe('nothing starts it but the command', () => {
    test('a higher version of the parser gives the backend no block to index', async () => {
      jest.replaceProperty(DigitalArtifactAnalyserService as unknown as { version: number }, 'version', DigitalArtifactAnalyserService.version + 1);
      expect(await OrdpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(getFirstInscriptionHeight('mainnet'), 10)).toEqual([]);
    });

    test('no other code of the backend refers to it', () => {
      const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);
      const using = sources(path.join(__dirname, '..')).filter((f) => /from '[^']*\/recalculat(ion|e-blocks)'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(path.join(__dirname, '..'), f));
      expect(using.sort()).toEqual(['__integration_tests__/recalculate-blocks.test.ts', 'tasks/_ordpool/recalculate-blocks.test.ts', 'tasks/_ordpool/recalculate-blocks.ts']);
    });
  });

  describe('statistics', () => {
    test('the listed blocks end as the backend writes them, every other block and the calendar commits stay', async () => {
      await DB.query(`INSERT INTO ordpool_stats_ots (txid, calendar, merkle_root, blockhash, blockheight) VALUES (?, 'alice', REPEAT('a', 32), ?, ?)`, [FIRST.tx[2].txid, FIRST.hash, FIRST.height]);
      const [ots, other, newest] = [await query('SELECT * FROM ordpool_stats_ots'), await statisticsOf(OTHER.hash), await statisticsOf(NEWEST.hash)];
      const summary = await summaryOf(FIRST.hash);
      const sources = sourcesWith();

      expect(await recalculate({}, sources)).toBe('complete');

      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(newSecond);
      expect(await statisticsOf(OTHER.hash)).toEqual(other);
      expect(await statisticsOf(NEWEST.hash)).toEqual(newest);
      expect(await query('SELECT * FROM ordpool_stats_ots')).toEqual(ots);
      expect(await summaryOf(FIRST.hash)).toEqual(summary);
      expect(sources.lines.filter((l) => l.startsWith('block '))).toEqual([
        expect.stringMatching(/^block 867441 list \d+ ms: version 1 -> 2, 11 txs, .*amounts_brc20_deploy 2 -> 1.*ordpool_stats_brc20_deploy 2 -> 1 rows/),
        expect.stringMatching(/^block 896246 range \d+ ms: version 1 -> 2, 5 txs, /),
      ]);
      expect(sources.lines.at(-1)).toMatch(/^complete, statistics: list 1 blocks in \d+ ms, range 1 blocks in \d+ ms, /);
    });

    test('a block the migration marked is taken again and ends as the backend writes it', async () => {
      await save(FIRST.hash, FIRST.height, await statsOf(FIRST));
      await save(SECOND.hash, SECOND.height, await statsOf(SECOND));
      await DB.query(`UPDATE state SET number = 15 WHERE name = 'ordpool_schema_version'`);
      await ordpoolDatabaseMigration.$initializeOrMigrateDatabase();
      const sources = sourcesWith();
      expect(await recalculate({}, sources)).toBe('complete');
      expect(sources.lines[0]).toContain('2 heights, 2 to do, 0 already done');
      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(newSecond);
    });

    test('a transaction that deploys one ticker twice ends with both deploys stored', async () => {
      const [{ txId }] = (await statsOf(FIRST)).brc20.brc20DeployAttempts;
      const twice = structuredClone(FIRST);
      const tx = twice.tx.find((t) => t.txid === txId)!; // why: the deploy came out of this block
      tx.vin.push(structuredClone(tx.vin[0]));
      const sources = sourcesWith({ readBlock: async () => structuredClone(twice) });
      expect(await recalculate({ heights: [FIRST.height] }, sources)).toBe('complete');
      const stored = (await statisticsOf(FIRST.hash)).ordpool_stats_brc20_deploy as { txid: string; deploy_index: number }[];
      expect(stored.map((r) => [r.txid, r.deploy_index])).toEqual([[txId, 0], [txId, 1]]);
    });

    test('a dry run computes and compares every block and leaves the database as it is', async () => {
      const before = await everything();
      const sources = sourcesWith();
      expect(await recalculate({ write: false }, sources)).toBe('complete');
      expect(sources.lines.filter((l) => /^block \d+ .*version 1 -> 2/.test(l))).toHaveLength(2);
      expect(await everything()).toEqual(before);
      expect(await query('SELECT * FROM ordpool_stats_daily')).toEqual([]);
    });

    test('the daily rows of the blocks are built anew, without what no block has any more', async () => {
      for (const table of ['ordpool_stats_atomical_op', 'ordpool_stats_counterparty']) {
        const kind = table.endsWith('op') ? 'operation' : 'message_type';
        await DB.query(`INSERT INTO ${table}_daily (day, ${kind}, count) VALUES (?, 'gone', 1), ('2024-10-25', 'gone', 1)`, [DAY]);
      }
      await DB.query(buildUpsertQuery(getFirstInscriptionHeight('mainnet'), ''));
      const deploys = async (): Promise<number> => (await query('SELECT amounts_brc20_deploy AS n FROM ordpool_stats_daily WHERE day = ?', [DAY]))[0].n;
      const before = await deploys();
      await recalculate();
      expect(await deploys()).toBe(before - 1);
      expect(await query(`SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, message_type, count FROM ordpool_stats_counterparty_daily WHERE day < '2025-01-01' ORDER BY day, message_type`)).toEqual([
        { day: '2024-10-25', message_type: 'gone', count: 1 },
        ...[...new Set([...newFirst.ordpool_stats_counterparty as RowDataPacket[]].map((r) => r.message_type as string))].map((message_type) => ({ day: DAY, message_type, count: 1 })),
        // The block of the same day that is not recalculated still has its row.
        { day: DAY, message_type: 'gone', count: 1 },
      ].sort((a, b) => a.day.localeCompare(b.day) || a.message_type.localeCompare(b.message_type)));
      expect(await query('SELECT operation, count FROM ordpool_stats_atomical_op_daily WHERE day = ?', [DAY])).toEqual((newFirst.ordpool_stats_atomical_op as RowDataPacket[]).map((r) => ({ operation: r.operation, count: 1 })));
      expect(newFirst.ordpool_stats_atomical_op).toHaveLength(1);
    });

    test('a daily row that does not agree with its blocks ends the run and is not kept', async () => {
      // A trigger stands for any reason why the stored day differs from its blocks.
      await DB.query('CREATE TRIGGER wrong_day BEFORE INSERT ON ordpool_stats_daily FOR EACH ROW SET NEW.amounts_rune_mint = NEW.amounts_rune_mint + 1');
      try {
        await expect(recalculate()).rejects.toThrow(/daily rows of 2024-10-26 do not agree with the blocks: amounts_rune_mint: stored \d+, counted \d+$/);
      } finally {
        await DB.query('DROP TRIGGER wrong_day');
      }
      expect(await query('SELECT * FROM ordpool_stats_daily')).toEqual([]);
    });

    test('a block whose CAT-21 mints would change ends the run and stays as it was', async () => {
      await DB.query('UPDATE ordpool_stats_cat21_mint SET first_owner = ? WHERE hash = ?', ['someone', FIRST.hash]);
      const before = await everything();
      await expect(recalculate()).rejects.toThrow(/^block 867441 .*the CAT-21 mints would change/);
      expect(await everything()).toEqual(before);
    });

    test('statistics that read back differently end the run and the block stays as it was', async () => {
      const before = await everything();
      const write = OrdpoolBlocksRepository.writeBlockOrdpoolStats.bind(OrdpoolBlocksRepository);
      jest.spyOn(OrdpoolBlocksRepository, 'writeBlockOrdpoolStats').mockImplementation(async (q, hash, height, stats) => {
        await write(q, hash, height, stats);
        await q('UPDATE ordpool_stats SET fees_rune_mints = fees_rune_mints + 1 WHERE hash = ?', [hash]);
      });
      await expect(recalculate()).rejects.toThrow(/^block 867441 .*read back differently: fees_rune_mints/);
      expect(await everything()).toEqual(before);
    });

    test('a satellite table with a row too many ends the run and the block stays as it was', async () => {
      const before = await everything();
      const write = OrdpoolBlocksRepository.writeBlockOrdpoolStats.bind(OrdpoolBlocksRepository);
      jest.spyOn(OrdpoolBlocksRepository, 'writeBlockOrdpoolStats').mockImplementation(async (q, hash, height, stats) => {
        await write(q, hash, height, stats);
        await q(`INSERT INTO ordpool_stats_rune_mint (hash, height, identifier, count) VALUES (?, ?, '1:1', 1)`, [hash, height]);
      });
      await expect(recalculate()).rejects.toThrow(/^block 867441 .*ordpool_stats_rune_mint holds 2 rows, computed 1/);
      expect(await everything()).toEqual(before);
    });
  });

  describe('flags', () => {
    test('only the ordpool bits change, every other value of the listed blocks and every other block stays', async () => {
      const [other, statistics] = [await summaryOf(OTHER.hash), await statisticsOf(FIRST.hash)];
      const parsed = await Promise.all(convertVerboseBlockToSimplePlus(FIRST).map((tx) => DigitalArtifactAnalyserService.analyseTransaction(tx, 0n)));

      expect(await recalculate({ kind: 'flags' })).toBe('complete');

      const row = await summaryOf(FIRST.hash);
      expect(row.version).toBe(RECALCULATED_FLAG_GENERATION);
      expect(row.transactions).toBe(JSON.stringify(summaryTxs(FIRST).map((tx, i) => ({ ...tx, flags: (TransactionFlags.v2 | TransactionFlags.cpfp_child | parsed[i]).toString() }))));
      expect(parsed.filter((f) => f !== 0n).length).toBeGreaterThan(5);
      expect((await summaryOf(SECOND.hash)).version).toBe(RECALCULATED_FLAG_GENERATION);
      expect(await summaryOf(OTHER.hash)).toEqual(other);
      expect(await statisticsOf(FIRST.hash)).toEqual(statistics);
    });

    test('a dry run leaves the summaries as they are', async () => {
      const before = await everything();
      const sources = sourcesWith();
      expect(await recalculate({ kind: 'flags', write: false }, sources)).toBe('complete');
      expect(sources.lines.filter((l) => /version 5 -> 6, \d+ txs, [1-9]\d* with other flags/.test(l))).toHaveLength(2);
      expect(await everything()).toEqual(before);
    });

    test('a stored calendar commit bit stays, one the table knows is added', async () => {
      const ots = OrdpoolTransactionFlags.ordpool_ots;
      const txs = summaryTxs(FIRST);
      txs[1].flags = (BigInt(txs[1].flags) | ots).toString();
      await BlocksSummariesRepository.$saveTransactions(FIRST.height, FIRST.hash, txs, ORDPOOL_PARSER_FLAG_GENERATION);
      await DB.query(`INSERT INTO ordpool_stats_ots (txid, calendar, merkle_root) VALUES (?, 'alice', REPEAT('a', 32))`, [FIRST.tx[2].txid]);
      await recalculate({ kind: 'flags' });
      expect((await storedFlags(FIRST.hash)).map((f) => (f & ots) === ots)).toEqual(FIRST.tx.map((_, i) => i === 1 || i === 2));
    });

    test('a calendar table that cannot be read ends the run before the first block', async () => {
      const before = await everything();
      await DB.query('RENAME TABLE ordpool_stats_ots TO ordpool_stats_ots_away');
      try {
        await expect(recalculate({ kind: 'flags' })).rejects.toThrow(/ordpool_stats_ots/);
      } finally {
        await DB.query('RENAME TABLE ordpool_stats_ots_away TO ordpool_stats_ots');
      }
      expect(await everything()).toEqual(before);
    });

    test.each([
      ['one transaction less', (txs: TransactionClassified[]) => txs.slice(1)],
      ['a foreign transaction', (txs: TransactionClassified[]) => [{ ...txs[0], txid: 'ee'.repeat(32) }, ...txs.slice(1)]],
      ['a transaction twice', (txs: TransactionClassified[]) => [txs[1], ...txs.slice(1)]],
    ])('a summary with %s ends the run and stays as it was', async (_name, change) => {
      await BlocksSummariesRepository.$saveTransactions(FIRST.height, FIRST.hash, change(summaryTxs(FIRST)), ORDPOOL_PARSER_FLAG_GENERATION);
      const before = await everything();
      await expect(recalculate({ kind: 'flags' })).rejects.toThrow(/^block 867441 .*the stored summary holds/);
      expect(await everything()).toEqual(before);
    });

    test('a summary below the generation of the backend is left to the backend', async () => {
      await DB.query('UPDATE blocks_summaries SET version = ? WHERE id = ?', [ORDPOOL_PARSER_FLAG_GENERATION - 1, FIRST.hash]);
      const before = await summaryOf(FIRST.hash);
      const sources = sourcesWith();
      await recalculate({ kind: 'flags' }, sources);
      expect(await summaryOf(FIRST.hash)).toEqual(before);
      expect(sources.lines).toContain('left to the backend, nothing current is stored: 867441');
    });
  });

  describe('beside the running backend', () => {
    const connections: PoolConnection[] = [];
    const connect = async (): Promise<PoolConnection> => {
      const connection = await (await DB.getPool()).getConnection();
      connections.push(connection);
      return connection;
    };
    afterEach(() => connections.splice(0).forEach((c) => c.destroy()));

    test('a bit the backend stores while the block is computed is not lost', async () => {
      const backend = await connect();
      const txs = summaryTxs(FIRST);
      txs[3].flags = (BigInt(txs[3].flags) | OrdpoolTransactionFlags.ordpool_ots).toString();
      await backend.query('START TRANSACTION');
      await backend.query('UPDATE blocks_summaries SET transactions = ? WHERE id = ?', [JSON.stringify(txs), FIRST.hash]);
      const run = recalculate({ kind: 'flags', heights: [FIRST.height] });
      await until('the run waits for the row', () => isWaiting('SELECT transactions, version FROM blocks_summaries'));
      await backend.query('COMMIT');
      await run;
      expect((await storedFlags(FIRST.hash))[3] & OrdpoolTransactionFlags.ordpool_ots).toBe(OrdpoolTransactionFlags.ordpool_ots);
    });

    test('an older state the backend stores after the recalculation does not replace it', async () => {
      const run = await connect();
      await run.query('START TRANSACTION');
      await run.query('UPDATE blocks_summaries SET transactions = ?, version = ? WHERE id = ?', ['[]', RECALCULATED_FLAG_GENERATION, FIRST.hash]);
      const backend = BlocksSummariesRepository.$saveTransactions(FIRST.height, FIRST.hash, summaryTxs(FIRST), ORDPOOL_PARSER_FLAG_GENERATION);
      await until('the backend waits for the row', () => isWaiting('INSERT INTO blocks_summaries'));
      await run.query('COMMIT');
      await backend;
      expect(await summaryOf(FIRST.hash)).toMatchObject({ transactions: '[]', version: RECALCULATED_FLAG_GENERATION });
    });

    test('a row of the backend\'s own generation is still replaced by it', async () => {
      await BlocksSummariesRepository.$saveTransactions(FIRST.height, FIRST.hash, [], 1);
      expect(await summaryOf(FIRST.hash)).toMatchObject({ transactions: '[]', version: 1 });
    });

    test('a block that leaves the best chain while it is computed is not written', async () => {
      const before = await statisticsOf(FIRST.hash);
      const summary = await summaryOf(FIRST.hash);
      for (const kind of ['statistics', 'flags'] as const) {
        await DB.query('UPDATE blocks SET stale = 0');
        const sources = sourcesWith();
        const read = sources.readBlock;
        sources.readBlock = async (hash) => { await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [hash]); return read(hash); };
        await recalculate({ kind, heights: [FIRST.height] }, sources);
        expect(sources.lines).toContainEqual(expect.stringMatching(/^block 867441 .*left alone, no longer in the best chain$/));
      }
      expect(await statisticsOf(FIRST.hash)).toEqual(before);
      expect(await summaryOf(FIRST.hash)).toEqual(summary);
    });

    test.each(['statistics', 'flags'] as const)('%s: a new block comes first, the next block waits until the backend has stored it', async (kind) => {
      const found = { hash: 'ef'.repeat(32), height: NEWEST.height + 1 };
      const sources = sourcesWith();
      let reads = 0;
      const read = sources.readBlock;
      sources.readBlock = (hash) => { reads++; sources.newestBlock = async () => found; return read(hash); };
      const run = recalculate({ kind }, sources);
      await until('the run waits', () => sources.lines.some((l) => l === `waiting for the backend to store block ${found.height} ${found.hash} in ${kind === 'statistics' ? 'ordpool_stats' : 'ordpool_stats and blocks_summaries'}`));
      await new Promise((r) => setTimeout(r, 300));
      expect(reads).toBe(1);
      await insertTestBlock({ ...found, poolId: null });
      await save(found.hash, found.height, await statsOf(SECOND));
      await BlocksSummariesRepository.$saveTransactions(found.height, found.hash, [], ORDPOOL_PARSER_FLAG_GENERATION);
      const [statistics, summary] = [await statisticsOf(found.hash), await summaryOf(found.hash)];
      expect(await run).toBe('complete');
      expect(reads).toBe(2);
      expect([await statisticsOf(found.hash), await summaryOf(found.hash)]).toEqual([statistics, summary]);
    });

    /** Each look at the node takes `minutes` on the clock of the run; `look` is told how many there were. */
    const withClock = (minutes: number, look: (n: number) => Promise<{ hash: string; height: number }>): ReturnType<typeof sourcesWith> => {
      let [looks, now] = [0, Date.UTC(2026, 11, 24, 12)];
      return sourcesWith({ now: () => new Date(now), newestBlock: async () => { looks++; now += minutes * 60_000; return look(looks); } });
    };
    const later = (n: number): { hash: string; height: number } => ({ hash: `${n}`.padStart(64, 'e'), height: NEWEST.height + n });

    test.each([
      ['statistics', 'ordpool_stats'],
      ['flags', 'ordpool_stats and blocks_summaries'],
    ] as const)('%s: a backend that stores nothing ends the run after 30 minutes, also when the node finds further blocks', async (kind, tables) => {
      // The first block of the run is written, from then on the backend stands still.
      const sources = withClock(16, async (n) => n === 1 ? NEWEST : later(n));
      await expect(recalculate({ kind }, sources)).rejects.toThrow(
        new RegExp(`^waited 32 minutes for the backend to store block ${later(2).height} ${later(2).hash} in ${tables}\\. 1 of 2 blocks done, the last one ${FIRST.height}, ${kind}: .*The same command goes on from here$`));
      expect(sources.lines.filter((l) => l.startsWith('waiting for 16 minutes for the backend to store block'))).toHaveLength(1);
      // The same command goes on where it ended.
      await lockIsFree();
      const again = sourcesWith();
      expect(await recalculate({ kind }, again)).toBe('complete');
      expect(again.lines[0]).toContain('2 heights, 1 to do, 1 already done');
    });

    test('a backend that is behind and stores block by block does not end the run', async () => {
      const sources = withClock(20, async (n) => {
        if (n > 1) { await save(later(n - 1).hash, later(n - 1).height, await statsOf(SECOND)); }
        return n <= 4 ? later(n) : NEWEST;
      });
      expect(await recalculate({}, sources)).toBe('complete');
      expect(sources.lines.filter((l) => l.startsWith('waiting for the backend to store block'))).toHaveLength(4);
    });

    test('the daily pause does not count as waiting', async () => {
      const sources = sourcesWith();
      let now = new Date('2026-12-24T20:59:00Z');
      sources.now = () => now;
      let stored = false;
      sources.newestBlock = async () => stored ? NEWEST : later(1);
      const run = recalculate({}, sources);
      await until('the run waits for the backend', () => sources.lines.some((l) => l.startsWith('waiting for the backend')));
      now = new Date('2026-12-24T21:00:00Z');
      await until('the run waits for the end of the pause', () => sources.lines.includes('waiting for the end of the daily pause at 01:00'));
      now = new Date('2026-12-25T00:00:00Z');
      await until('the run waits for the backend again', () => sources.lines.filter((l) => l.startsWith('waiting for the backend')).length === 2);
      stored = true;
      expect(await run).toBe('complete');
      expect(sources.lines.filter((l) => / minutes /.test(l))).toEqual([]);
    });

    test.each(['statistics', 'flags'] as const)('no second run starts beside one of %s', async (kind) => {
      const holder = await connect();
      await holder.query(`SELECT GET_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation'), 0)`);
      const before = await everything();
      await expect(recalculate({ kind })).rejects.toThrow('another recalculation is running');
      expect(await everything()).toEqual(before);
    });

    test('a deadlock with the backend is tried again', async () => {
      const write = OrdpoolBlocksRepository.writeBlockOrdpoolStats.bind(OrdpoolBlocksRepository);
      const spy = jest.spyOn(OrdpoolBlocksRepository, 'writeBlockOrdpoolStats').mockImplementationOnce(async (...args) => {
        await write(...args);
        throw Object.assign(new Error('Deadlock found'), { errno: 1213 });
      });
      expect(await recalculate({ heights: [FIRST.height] })).toBe('complete');
      expect(spy).toHaveBeenCalledTimes(2);
      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
    });
  });

  describe('the generation of the flags', () => {
    const settings = { ...config.MEMPOOL };
    const read = (): jest.SpyInstance => jest.spyOn(bitcoinApi, '$getTxsForBlock').mockResolvedValue([]);
    beforeEach(() => Object.assign(config.MEMPOOL, { BLOCKS_SUMMARIES_INDEXING: true, GOGGLES_INDEXING: true, BACKEND: 'esplora' }));
    afterEach(() => { Object.assign(config.MEMPOOL, settings); });

    test('viewing and classifying recompute neither a recalculated block nor one outside the list', async () => {
      await recalculate({ kind: 'flags' });
      const before = await everything();
      const spy = read();
      jest.spyOn(blocks, 'getCurrentBlockHeight').mockReturnValue(NEWEST.height);
      for (const { hash } of [FIRST, SECOND, OTHER]) {
        expect(await blocks.$getStrippedBlockTransactions(hash)).toEqual(JSON.parse((await summaryOf(hash)).transactions));
      }
      await blocks.$classifyBlocks();
      expect(spy).not.toHaveBeenCalled();
      expect(await everything()).toEqual(before);
    });

    test('indexing a recalculated block again does not take it back', async () => {
      await recalculate({ kind: 'flags' });
      const before = await summaryOf(FIRST.hash);
      const spy = read();
      // What the reindexing paths call: past the memory and past the database.
      await blocks.$getStrippedBlockTransactions(FIRST.hash, true, true, undefined, FIRST.height);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await summaryOf(FIRST.hash)).toEqual(before);
    });

    test('a block below the generation of the backend is classified, so the two tests above can fail', async () => {
      await DB.query('UPDATE blocks_summaries SET version = 4 WHERE id = ?', [OTHER.hash]);
      const spy = read();
      jest.spyOn(blocks, 'getCurrentBlockHeight').mockReturnValue(NEWEST.height);
      await blocks.$classifyBlocks();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toBe(OTHER.hash);
    });
  });

  describe('stopping', () => {
    test('a run that was stopped goes on with the same command where it ended', async () => {
      const stop = new AbortController();
      const sources = sourcesWith();
      const log = sources.log;
      sources.log = (line) => { log(line); if (line.startsWith('block 867441')) { stop.abort(); } };
      expect(await recalculate({}, sources, stop)).toBe('stopped');
      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(oldSecond);

      const again = sourcesWith();
      expect(await recalculate({}, again)).toBe('complete');
      expect(again.lines[0]).toContain('2 heights, 1 to do, 1 already done');
      expect(again.lines.filter((l) => l.startsWith('block '))).toHaveLength(1);
      expect(await statisticsOf(SECOND.hash)).toEqual(newSecond);
      expect((await query(`SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day FROM ordpool_stats_daily ORDER BY day`)).map((r) => r.day)).toEqual([DAY, '2025-05-11']);
    });

    test('a signal while the node is being read ends the run at once', async () => {
      const stop = new AbortController();
      const before = await everything();
      const run = recalculate({}, sourcesWith({ readBlock: () => { setTimeout(() => stop.abort(), 50); return new Promise(() => undefined); } }), stop);
      expect(await run).toBe('stopped');
      expect(await everything()).toEqual(before);
    });

    test('it starts no block in the daily pause and goes on afterwards', async () => {
      const sources = sourcesWith();
      let now = new Date('2026-12-24T23:55:00Z');
      sources.now = () => now;
      const run = recalculate({}, sources);
      await until('the run waits', () => sources.lines.includes('waiting for the end of the daily pause at 01:00'));
      expect(await statisticsOf(FIRST.hash)).toEqual(oldFirst);
      now = new Date('2026-12-25T00:00:00Z');
      expect(await run).toBe('complete');
    });

    test.each([
      ['too little free disk space', { freeBytes: async () => 299e9 }, /^only 299.0 GB free on \//],
      ['a node that fails', { readBlock: async () => { throw new Error('Block not found'); } }, /^block 867441 .*Block not found/],
      ['another block than the one asked for', { readBlock: async () => SECOND }, /^block 867441 .*the node answered with block 896246/],
    ] as [string, Partial<RecalculationSources>, RegExp][])('%s ends the run, nothing is written', async (_name, change, message) => {
      const before = await everything();
      await expect(recalculate({}, sourcesWith(change))).rejects.toThrow(message);
      expect(await everything()).toEqual(before);
    });

    test('a block the backend gives up on during the run ends it', async () => {
      const sources = sourcesWith();
      const read = sources.readBlock;
      sources.readBlock = async (hash) => { await OrdpoolSkippedBlocksRepository.upsertSkippedBlock(NEWEST.height, NEWEST.hash, 'x'); return read(hash); };
      await expect(recalculate({}, sources)).rejects.toThrow(/^the backend gave up on a block/);
      expect(await statisticsOf(SECOND.hash)).toEqual(oldSecond);
    });

    test('a height without a block ends the run before the first block', async () => {
      const before = await everything();
      await expect(recalculate({ heights: [FIRST.height, 867_443] })).rejects.toThrow('no block is stored at 867443');
      expect(await everything()).toEqual(before);
    });

    test('a parser that reads the known transaction as something else ends the run before the first block', async () => {
      const before = await everything();
      const analyse = DigitalArtifactAnalyserService.analyseTransactions.bind(DigitalArtifactAnalyserService);
      jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransactions').mockImplementation((txs, options) => analyse(txs.map((tx) => ({ ...tx, vin: tx.vin.map((vin) => ({ ...vin, scriptsig: undefined })) })), options));
      await expect(recalculate()).rejects.toThrow(/^the parser of this build reads 8114d009/);
      expect(await everything()).toEqual(before);
    });
  });

  describe('as a program of its own', () => {
    const children: ChildProcess[] = [];
    let node: http.Server;
    let folder: string;

    beforeAll(async () => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'recalculate-'));
      // Answers the two calls the program makes, as Bitcoin Core does.
      node = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          const { id, method, params } = JSON.parse(body);
          const block = [FIRST, SECOND].find((b) => b.hash === params[0]);
          const result = method === 'getblockchaininfo' ? { bestblockhash: NEWEST.hash, blocks: NEWEST.height } : method === 'getblock' && params[1] === 2 ? block : undefined;
          res.writeHead(result ? 200 : 500, { 'content-type': 'application/json' });
          res.end(JSON.stringify(result ? { result, error: null, id } : { result: null, error: { code: -1, message: `unexpected ${method}` }, id }));
        });
      });
      await new Promise<void>((resolve) => node.listen(0, '127.0.0.1', resolve));
      const settings = JSON.parse(fs.readFileSync(process.env.MEMPOOL_CONFIG_FILE as string, 'utf8'));
      settings.CORE_RPC.PORT = (node.address() as AddressInfo).port;
      fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(settings));
      fs.writeFileSync(path.join(folder, 'heights.txt'), `${FIRST.height}\n`);
    });
    afterEach(() => children.splice(0).forEach((c) => c.kill('SIGKILL')));
    afterAll(async () => {
      await new Promise((resolve) => node.close(resolve));
      fs.rmSync(folder, { recursive: true });
    });

    /** The clock of the program is the real one; its pause lies hours away from now. */
    const inHours = (hours: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now() + hours * 3_600_000);

    const start = (settings: Record<string, string> = {}): { child: ChildProcess; output: () => string; exit: Promise<number | string | null> } => {
      const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/tasks/_ordpool/recalculate-blocks.ts'], {
        cwd: path.join(__dirname, '../..'),
        env: {
          ...process.env, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'),
          MODE: 'write', KIND: 'statistics', START: `${SECOND.height}`, END: `${SECOND.height}`, HEIGHTS_FILE: path.join(folder, 'heights.txt'),
          PAUSE_MS: '0', PAUSE_FROM: inHours(6), PAUSE_TO: inHours(7), MIN_FREE_GB: '0', DISK_PATH: '/', ...settings,
        },
      });
      children.push(child);
      let output = '';
      child.stdout.on('data', (d) => { output += d; });
      child.stderr.on('data', (d) => { output += d; });
      return { child, output: () => output, exit: new Promise((resolve) => child.on('exit', (code, signal) => resolve(code ?? signal))) };
    };

    /** Holds a row the program needs in the middle of its first block, after it has overwritten the main row. */
    const holdFirstBlock = async (): Promise<PoolConnection> => {
      const holder = await (await DB.getPool()).getConnection();
      await holder.query('START TRANSACTION');
      await holder.query('SELECT * FROM ordpool_stats_counterparty WHERE hash = ? FOR UPDATE', [FIRST.hash]);
      return holder;
    };
    const inTheMiddle = (): Promise<void> => until('the program is in the middle of the first block', () => isWaiting('DELETE FROM ordpool_stats_counterparty'));

    test('it recalculates range and list and says so', async () => {
      const { exit, output } = start();
      expect([await exit, output()]).toEqual([0, expect.stringMatching(/recalculation: complete, statistics: list 1 blocks in \d+ ms, range 1 blocks/)]);
      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(newSecond);
    }, 60_000);

    test('SIGTERM in the middle of a block: that block is written whole, the next one not at all', async () => {
      const holder = await holdFirstBlock();
      const { child, exit, output } = start();
      await inTheMiddle();
      child.kill('SIGTERM');
      await until('the signal arrived', () => output().includes('SIGTERM, stopping after the current block'));
      await holder.query('ROLLBACK');
      holder.release();
      expect([await exit, output()]).toEqual([3, expect.stringContaining('recalculation: stopped, statistics: list 1 blocks')]);
      expect(await statisticsOf(FIRST.hash)).toEqual(newFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(oldSecond);
    }, 60_000);

    test('SIGKILL in the middle of a block: the block is as before, and the next run starts at once', async () => {
      const holder = await holdFirstBlock();
      const { child, exit } = start();
      await inTheMiddle();
      child.kill('SIGKILL');
      expect(await exit).toBe('SIGKILL');
      await holder.query('ROLLBACK');
      holder.release();
      // The server notices the dead connection once the statement it waits in returns.
      await lockIsFree();
      expect(await statisticsOf(FIRST.hash)).toEqual(oldFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(oldSecond);
      expect(await recalculate()).toBe('complete');
    }, 60_000);

    test('the database connection breaks in the middle of a block: the run ends and the block is as before', async () => {
      const holder = await holdFirstBlock();
      const { exit, output } = start();
      await inTheMiddle();
      const [{ id }] = await query(`SELECT IS_USED_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation')) AS id`);
      await DB.query(`KILL CONNECTION ${id}`);
      expect([await exit, output()]).toEqual([1, expect.stringMatching(/recalculation: HALTED: block 867441/)]);
      await holder.query('ROLLBACK');
      holder.release();
      expect(await statisticsOf(FIRST.hash)).toEqual(oldFirst);
      expect(await statisticsOf(SECOND.hash)).toEqual(oldSecond);
    }, 60_000);

    test('without its settings it says how it is used and does nothing', async () => {
      const before = await everything();
      const { exit, output } = start({ MODE: '' });
      expect([await exit, output()]).toEqual([2, expect.stringMatching(/MODE is neither dry-run nor write.*\nUsage: /)]);
      expect(await everything()).toEqual(before);
    }, 60_000);
  });
});
