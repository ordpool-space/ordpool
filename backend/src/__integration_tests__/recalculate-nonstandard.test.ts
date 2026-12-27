import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RowDataPacket } from 'mysql2';

import { IEsploraApi } from '../api/bitcoin/esplora-api.interface';
import DB from '../database';
import { TransactionFlags } from '../mempool.interfaces';
import { FlagLogEntry, FlagLogReader, FlagLogWriter, sha256 } from '../tasks/_ordpool/flag-log';
import { NonstandardCounts, NonstandardOptions, NonstandardRun, NonstandardSources } from '../tasks/_ordpool/recalculate-nonstandard';
import { Recalculation } from '../tasks/_ordpool/recalculation';
import { ANCHOR_SPEND_HEIGHT as HEIGHT, anchorSpend } from './nonstandard-fixtures';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

const MARK = TransactionFlags.nonstandard;
const OTHER_BITS = TransactionFlags.v2 | (1n << 60n);
const NONE: NonstandardCounts = { changedRows: 0, unchangedRows: 0, withoutRow: 0, leftToBackend: 0, unreadable: 0, cleared: 0, nonstandard: 0, otherCause: 0, unknown: 0 };
const query = async (sql: string, params: unknown[] = []): Promise<RowDataPacket[]> => (await DB.query<RowDataPacket[]>(sql, params))[0];
const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
const id = (n: number): string => n.toString(16).padStart(64, 'a');

// What the node answers: an anchor spend, one that is too large as well, a payment without an anchor. It does not know the fourth.
const [ANCHOR, LARGE, PLAIN, UNKNOWN, UNMARKED] = [1, 2, 3, 4, 5].map(id);
const NODE = new Map<string, IEsploraApi.Transaction>([
  [ANCHOR, anchorSpend({ txid: ANCHOR })], [LARGE, anchorSpend({ txid: LARGE, weight: 400_001 })], [PLAIN, anchorSpend({ txid: PLAIN, prevoutScript: `0014${'ab'.repeat(20)}`, prevoutType: 'v0_p2wpkh' })], [UNMARKED, anchorSpend({ txid: UNMARKED })],
]);
const textOf = (txids: string[], unmarked = [UNMARKED]): string => JSON.stringify(txids.map((txid, i) => ({
  txid, fee: 1000 + i, vsize: 141.25, value: 546 * i, rate: 7.123456789012345 + i, flags: `${unmarked.includes(txid) ? OTHER_BITS : OTHER_BITS | MARK}`, time: 1_700_000_000,
})));
const ALL = [ANCHOR, LARGE, PLAIN, UNKNOWN, UNMARKED];

/** The run against MariaDB: which rows of the two tables it changes, that nothing else in them moves, and the way back. */
describe('recalculate-nonstandard (integration, live MariaDB)', () => {
  const LOGS = fs.mkdtempSync(path.join(os.tmpdir(), 'nonstandard-'));
  const OPTIONS: NonstandardOptions = { write: true, templates: true, start: HEIGHT, end: HEIGHT, control: [], pauseMs: 0, dailyPause: { from: '03:20', to: '04:30' }, minFreeBytes: 100e9, diskPath: '/', flagLog: null };
  let logs = 0;
  let poolId: number;
  let lines: string[];
  let asked: string[][];

  async function store(height: number, summary: string | null, template: string | null = null, version = 6): Promise<void> {
    await insertTestBlock({ height, hash: hashOf(height), poolId, weight: 3_994_052, tx_count: 5, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
    if (summary !== null) { await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, ?)', [height, hashOf(height), summary, version]); }
    if (template !== null) { await DB.query('INSERT INTO blocks_templates (id, template, version) VALUES (?, ?, 1)', [hashOf(height), template]); }
  }
  const everything = async (): Promise<unknown> => Promise.all(['blocks', 'blocks_summaries', 'blocks_templates'].map((table) => query(`SELECT * FROM ${table} ORDER BY 1`)));
  const summaryOf = async (height: number): Promise<string> => (await query('SELECT transactions FROM blocks_summaries WHERE id = ?', [hashOf(height)]))[0].transactions;
  const templateOf = async (height: number): Promise<string> => (await query('SELECT template FROM blocks_templates WHERE id = ?', [hashOf(height)]))[0].template;
  const entriesOf = (file: string): FlagLogEntry[] => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '' && l !== '{"cut":true}').map((l) => JSON.parse(l));
  const newLog = (): string => path.join(LOGS, `${++logs}.ndjson`);

  /** As the program does it: a run that writes opens its log first. */
  async function run(changes: Partial<NonstandardOptions> = {}, sources: Partial<NonstandardSources> = {}, stop = new AbortController()) {
    const options = { ...OPTIONS, ...changes };
    if (options.write) { options.flagLog ??= newLog(); }
    const flagLog = options.flagLog === null ? null : await FlagLogWriter.open(options.flagLog);
    try {
      const program = new NonstandardRun(options, {
        readTransactions: async (txids) => { asked.push(txids); return txids.flatMap((txid) => structuredClone(NODE.get(txid)) ?? []); },
        freeBytes: async () => 400e9, now: () => new Date('2026-12-27T12:00:00Z'), flagLog, log: (line) => lines.push(line), ...sources,
      }, stop.signal);
      const result = await program.run();
      return { result, counts: program.counts };
    } finally {
      await flagLog?.close();
      await lockIsFree();
    }
  }
  /** The way back as recalculate-blocks.js with KIND=flags-undo does it. */
  async function undo(file: string, heights: number[], write = true): Promise<string[]> {
    const flagLog = await FlagLogReader.open(file);
    const said: string[] = [];
    try {
      const newest = { hash: hashOf(999_999), height: 999_999 };
      await DB.query('INSERT IGNORE INTO ordpool_stats_skipped (hash, height, last_error) VALUES (?, ?, ?)', [newest.hash, newest.height, 'test']);
      await DB.query(`INSERT IGNORE INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, '[]', 6)`, [newest.height, newest.hash]);
      expect(await new Recalculation({ kind: 'flags-undo', write, heights, listed: new Set(), pauseMs: 0, dailyPause: OPTIONS.dailyPause, minFreeBytes: 0, diskPath: '/', flagLog: file }, {
        readBlock: () => { throw new Error('the way back reads no block'); }, newestBlock: async () => newest, freeBytes: async () => 400e9,
        now: () => new Date('2026-12-27T12:00:00Z'), flagLog, log: (line) => said.push(line),
      }, new AbortController().signal).run()).toBe('complete');
      await lockIsFree();
      return said;
    } finally {
      await flagLog.close();
      await DB.query('DELETE FROM blocks_summaries WHERE id = ?', [hashOf(999_999)]);
    }
  }
  /** The server notices the end of a run's connection a moment after the run itself. */
  async function lockIsFree(): Promise<void> {
    for (let i = 0; i < 600; i++) {
      if ((await query(`SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation')) AS free`))[0].free === 1) { return; }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the lock was never free');
  }

  jest.setTimeout(30_000);
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120_000);
  beforeEach(async () => {
    [lines, asked] = [[], []];
    await cleanupTestData();
    await cleanupOrdpoolStats();
    poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
  });
  afterAll(async () => {
    fs.rmSync(LOGS, { recursive: true, force: true });
    await cleanupTestData();
    await cleanupOrdpoolStats();
  });

  test('nothing starts it but the command: no other code of the backend refers to it', () => {
    const src = path.join(__dirname, '..');
    const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? sources(path.join(dir, e.name)) : [path.join(dir, e.name)]);
    const using = sources(src).filter((f) => f.endsWith('.ts') && /from '[^']*\/recalculate-nonstandard'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(src, f));
    expect(using.sort()).toEqual(['__integration_tests__/recalculate-nonstandard.test.ts', 'tasks/_ordpool/recalculate-nonstandard.test.ts']);
  });

  test('takes the mark only off the anchor spend, in both tables, and logs each row; the way back restores every character', async () => {
    await store(HEIGHT, textOf(ALL), textOf([ANCHOR, UNKNOWN]));
    await store(HEIGHT + 1, textOf([ANCHOR]));
    const before = await everything();
    const file = newLog();

    expect(await run({ flagLog: file })).toEqual({ result: 'complete', counts: {
      blocks_summaries: { ...NONE, changedRows: 1, cleared: 1, nonstandard: 1, otherCause: 1, unknown: 1 },
      blocks_templates: { ...NONE, changedRows: 1, cleared: 1, unknown: 1 },
    } });
    const [summary, template] = [textOf(ALL, [ANCHOR, UNMARKED]), textOf([ANCHOR, UNKNOWN], [ANCHOR])];
    expect([await summaryOf(HEIGHT), await templateOf(HEIGHT)]).toEqual([summary, template]);
    expect(await query('SELECT version FROM blocks_summaries UNION ALL SELECT version FROM blocks_templates')).toEqual([{ version: 6 }, { version: 6 }, { version: 1 }]);
    expect(await summaryOf(HEIGHT + 1)).toBe(textOf([ANCHOR]));
    const changes = [[ANCHOR, `${OTHER_BITS | MARK}`, `${OTHER_BITS}`]];
    expect(entriesOf(file)).toEqual([
      { height: HEIGHT, hash: hashOf(HEIGHT), from: 6, to: 6, before: sha256(textOf(ALL)), after: sha256(summary), changes },
      { table: 'blocks_templates', height: HEIGHT, hash: hashOf(HEIGHT), from: 1, to: 1, before: sha256(textOf([ANCHOR, UNKNOWN])), after: sha256(template), changes },
    ]);
    // The marked transactions only, and none of them twice.
    expect(asked).toEqual([[ANCHOR, LARGE, PLAIN, UNKNOWN]]);

    const written = await everything();
    expect(await undo(file, [HEIGHT], false)).toContain('2 restored, 0 skipped, 0 built anew by the backend, 0 without a row');
    expect(await everything()).toEqual(written);
    const said = await undo(file, [HEIGHT]);
    expect(said).toContain('2 restored, 0 skipped, 0 built anew by the backend, 0 without a row');
    expect(said[0]).toContain('1 heights, 1 blocks and 1 templates of them in the log, 0 heights not in it');
    expect(await everything()).toEqual(before);
    expect(await undo(file, [HEIGHT])).toContain('0 restored, 2 skipped, 0 built anew by the backend, 0 without a row');
    expect(await everything()).toEqual(before);
  });

  test('the way back keeps the two tables apart, also where both rows end with the same text and version', async () => {
    // Both transactions lose the mark in the template, in the block only the first one has it.
    await store(HEIGHT, textOf([ANCHOR, UNMARKED]), textOf([ANCHOR, UNMARKED], []));
    await DB.query('UPDATE blocks_templates SET version = 6');
    const before = await everything();
    const file = newLog();
    await run({ flagLog: file });
    expect(await summaryOf(HEIGHT)).toBe(await templateOf(HEIGHT));
    expect(await undo(file, [HEIGHT])).toContain('2 restored, 0 skipped, 0 built anew by the backend, 0 without a row');
    expect(await everything()).toEqual(before);
  });

  test('without the switch the templates are neither read nor changed', async () => {
    await store(HEIGHT, textOf([ANCHOR]), textOf([ANCHOR]));
    expect((await run({ templates: false })).counts).toEqual({ blocks_summaries: { ...NONE, changedRows: 1, cleared: 1 } });
    expect(await templateOf(HEIGHT)).toBe(textOf([ANCHOR]));
  });

  test('a dry run counts the same and writes nothing', async () => {
    await store(HEIGHT, textOf(ALL), textOf([ANCHOR]));
    const before = await everything();
    const { counts } = await run({ write: false, control: [HEIGHT] });
    expect([counts.blocks_summaries?.cleared, counts.blocks_templates?.cleared]).toEqual([1, 1]);
    expect(await everything()).toEqual(before);
  });

  test('a dry run that finds no wrong mark in a known block fails and names it', async () => {
    await store(HEIGHT, textOf([ANCHOR]));
    await store(HEIGHT + 1, textOf([LARGE]), textOf([ANCHOR]));
    await expect(run({ write: false, end: HEIGHT + 1, control: [HEIGHT, HEIGHT + 1] })).rejects.toThrow(`no wrong mark found at ${HEIGHT + 1}, which CONTROL names`);
  });

  test('asks the node nothing for a block without a mark', async () => {
    await store(HEIGHT, textOf([UNMARKED]), '[]');
    expect((await run()).counts).toEqual({ blocks_summaries: { ...NONE, unchangedRows: 1 }, blocks_templates: { ...NONE, unchangedRows: 1 } });
    expect(asked).toEqual([]);
  });

  test('leaves what the backend computes itself, what is missing and a text it does not write, and counts them', async () => {
    await store(HEIGHT, textOf([ANCHOR]), null, 4);
    await store(HEIGHT + 1, null);
    await store(HEIGHT + 2, ` ${textOf([ANCHOR])}`);
    await store(HEIGHT + 3, textOf([ANCHOR, ANCHOR]));
    const before = await everything();
    expect((await run({ end: HEIGHT + 3 })).counts).toEqual({
      blocks_summaries: { ...NONE, leftToBackend: 1, withoutRow: 1, unreadable: 2 }, blocks_templates: { ...NONE, withoutRow: 4 },
    });
    expect(await everything()).toEqual(before);
  });

  test('asks for many transactions in several requests', async () => {
    const txids = Array.from({ length: 101 }, (_, i) => id(1000 + i));
    await store(HEIGHT, textOf(txids));
    const { counts } = await run({}, { readTransactions: async (some) => { asked.push(some); return some.map((txid) => anchorSpend({ txid })); } });
    expect(asked.map((a) => a.length)).toEqual([50, 50, 1]);
    expect(counts.blocks_summaries?.cleared).toBe(101);
    expect(await summaryOf(HEIGHT)).toBe(textOf(txids, txids));
  });

  test('what the backend stores while the node answers is not lost', async () => {
    await store(HEIGHT, textOf([ANCHOR]));
    const newer = textOf([UNMARKED, ANCHOR, LARGE]);
    await run({}, { readTransactions: async (txids) => {
      await DB.query('UPDATE blocks_summaries SET transactions = ? WHERE id = ?', [newer, hashOf(HEIGHT)]);
      return txids.map((txid) => anchorSpend({ txid }));
    } });
    expect(await summaryOf(HEIGHT)).toBe(textOf([UNMARKED, ANCHOR, LARGE], [UNMARKED, ANCHOR]));
  });

  test('a node that fails ends the run, the same command goes on and changes nothing twice', async () => {
    for (const offset of [0, 1, 2]) { await store(HEIGHT + offset, textOf([ANCHOR, UNKNOWN])); }
    const file = newLog();
    let calls = 0;
    await expect(run({ end: HEIGHT + 2, flagLog: file }, { readTransactions: async (txids) => {
      if (++calls === 2) { throw new Error('the node is gone'); }
      return txids.flatMap((txid) => NODE.get(txid) ?? []);
    } })).rejects.toThrow(`block ${HEIGHT + 1} ${hashOf(HEIGHT + 1)}: the node is gone`);
    expect(entriesOf(file).map((e) => e.height)).toEqual([HEIGHT]);

    expect((await run({ end: HEIGHT + 2, flagLog: file })).counts.blocks_summaries).toEqual({ ...NONE, changedRows: 2, unchangedRows: 1, cleared: 2, unknown: 3 });
    expect((await run({ end: HEIGHT + 2, flagLog: file })).counts.blocks_summaries).toEqual({ ...NONE, unchangedRows: 3, unknown: 3 });
    expect(entriesOf(file).map((e) => e.height)).toEqual([HEIGHT, HEIGHT + 1, HEIGHT + 2]);
  });

  test('a log that cannot be written leaves the row as it was', async () => {
    await store(HEIGHT, textOf([ANCHOR]));
    const spy = jest.spyOn(FlagLogWriter.prototype, 'append').mockRejectedValue(new Error('disk full'));
    await expect(run()).rejects.toThrow('disk full');
    spy.mockRestore();
    expect(await summaryOf(HEIGHT)).toBe(textOf([ANCHOR]));
  });

  test('a signal while the node answers stops the run before the row is written', async () => {
    await store(HEIGHT, textOf([ANCHOR]));
    const stop = new AbortController();
    const { result } = await run({}, { readTransactions: async (txids) => { stop.abort(); return txids.map((txid) => anchorSpend({ txid })); } }, stop);
    expect(result).toBe('stopped');
    expect(await summaryOf(HEIGHT)).toBe(textOf([ANCHOR]));
  });

  test('ends before the first row when a height has no block or the disk is too full', async () => {
    await store(HEIGHT, textOf([ANCHOR]));
    await expect(run({ end: HEIGHT + 1 })).rejects.toThrow(`no block is stored at 1 heights, the first is ${HEIGHT + 1}`);
    await expect(run({}, { freeBytes: async () => 99e9 })).rejects.toThrow('only 99.0 GB free on /');
    expect(await summaryOf(HEIGHT)).toBe(textOf([ANCHOR]));
  });

  test('does not start beside another recalculation', async () => {
    const connection = await (await DB.getPool()).getConnection();
    try {
      await connection.query(`SELECT GET_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation'), 0)`);
      await expect(new NonstandardRun({ ...OPTIONS, write: false }, {} as NonstandardSources, new AbortController().signal).run()).rejects.toThrow('another recalculation is running');
    } finally {
      connection.destroy();
      await lockIsFree();
    }
  });
});
