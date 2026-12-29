import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RowDataPacket } from 'mysql2';

import { IEsploraApi } from '../api/bitcoin/esplora-api.interface';
import DB from '../database';
import { TransactionFlags as F } from '../mempool.interfaces';
import { FlagLogEntry, FlagLogReader, FlagLogWriter, sha256 } from '../tasks/_ordpool/flag-log';
import { Recalculation } from '../tasks/_ordpool/recalculation';
import { StaticFlagCounts, StaticFlagOptions, StaticFlagRun, StaticFlagSources } from '../tasks/_ordpool/recalculate-static-flags';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/** Real transactions with the flags our database held for them. The source is in the file. */
const real = require('../__tests__/api/test-data/stored-flag-transactions.json');
const [ANCHOR, ORDINARY, STACK_ITEM]: IEsploraApi.Transaction[] = [real.anchorSpend.tx, real.ordinary.tx, real.largeStackItem.tx];
const HEIGHT = 980_222;
const NONE: StaticFlagCounts = { transactions: 0, changedRows: 0, unchangedRows: 0, withoutRow: 0, leftToBackend: 0, unreadable: 0, otherMultisig: 0, unexplained: 0, deviations: {} };
const DAILY_PAUSE = { from: '03:20', to: '04:30' };
const NOW = (): Date => new Date('2026-12-28T12:00:00Z');
const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
const query = async (sql: string, params: unknown[] = []): Promise<RowDataPacket[]> => (await DB.query<RowDataPacket[]>(sql, params))[0];

const ANCHOR_FLAGS = BigInt(real.anchorSpend.storedFlags);
const ORDINARY_FLAGS = BigInt(real.ordinary.storedFlags);
/** What the backend computes for the third transaction, and a parser flag no run may touch. */
const STACK_ITEM_FLAGS = F.v2 | F.rbf | F.p2tr | F.p2wpkh | F.nonstandard | F.sighash_default | F.sighash_all | F.ordpool_cat21;

type Row = [tx: IEsploraApi.Transaction, flags: bigint];
const textOf = (rows: Row[]): string => JSON.stringify(rows.map(([tx, flags], i) => ({
  txid: tx.txid, fee: tx.fee, vsize: tx.weight / 4, value: 546 * i, rate: 1.8674136321195145 + i, flags: `${flags}`, time: 1_792_259_560,
})));

/** The run against MariaDB: what it compares, what it changes, what it leaves alone, and the way back. */
describe('recalculate-static-flags (integration, live MariaDB)', () => {
  const LOGS = fs.mkdtempSync(path.join(os.tmpdir(), 'static-flags-'));
  const OPTIONS: StaticFlagOptions = { bits: ['nonstandard'], sample: null, source: 'esplora', heights: null, write: true, start: HEIGHT, end: HEIGHT, control: [], pauseMs: 0, dailyPause: DAILY_PAUSE, minFreeBytes: 0, diskPath: '/', flagLog: null };
  const COMPARE = { bits: null, write: false };
  let logs = 0;
  let poolId: number;
  let lines: string[];
  let read: string[];
  let node: Map<string, IEsploraApi.Transaction[]>;

  /** Stores a block and gives the node its transactions. */
  async function store(height: number, rows: Row[], { text = textOf(rows), version = 6 }: { text?: string | null; version?: number } = {}): Promise<void> {
    await insertTestBlock({ height, hash: hashOf(height), poolId, weight: 3_994_052, tx_count: rows.length, blockTimestamp: new Date('2026-12-16T17:52:40Z') });
    if (text !== null) { await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, ?)', [height, hashOf(height), text, version]); }
    node.set(hashOf(height), rows.map(([tx]) => tx));
  }
  const rows = async (): Promise<RowDataPacket[]> => query('SELECT id, transactions, version FROM blocks_summaries ORDER BY height');
  const newLog = (): string => path.join(LOGS, `${++logs}.ndjson`);
  async function lockIsFree(): Promise<void> {
    for (let i = 0; i < 600; i++) {
      if ((await query(`SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation')) AS free`))[0].free === 1) { return; }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the lock was never free');
  }
  function programOf(options: StaticFlagOptions, flagLog: FlagLogWriter | null, sources: Partial<StaticFlagSources> = {}, stop = new AbortController()): StaticFlagRun {
    return new StaticFlagRun(options, {
      readBlockTransactions: async (hash) => { read.push(hash); return structuredClone(node.get(hash) ?? []); },
      freeBytes: async () => 400e9, now: NOW, flagLog, log: (line) => lines.push(line), ...sources,
    }, stop.signal);
  }
  /** One run; `failed` is the message it ended with. */
  async function run(changes: Partial<StaticFlagOptions> = {}, sources: Partial<StaticFlagSources> = {}, stop?: AbortController): Promise<{ result?: string; failed?: string; counts: StaticFlagCounts }> {
    const options = { ...OPTIONS, ...changes };
    if (options.write) { options.flagLog ??= newLog(); }
    const flagLog = options.flagLog === null ? null : await FlagLogWriter.open(options.flagLog);
    const program = programOf(options, flagLog, sources, stop);
    try {
      return { result: await program.run(), counts: program.counts };
    } catch (e) {
      return { failed: (e as Error).message, counts: program.counts };
    } finally {
      await flagLog?.close();
      await lockIsFree();
    }
  }
  const ANCHOR_REASON = 'nonstandard set: anchor called unknown';
  const STACK_REASON = 'nonstandard missing: taproot script path';
  const at = (count: number, lowest = HEIGHT, highest = lowest): object => ({ count, lowest, highest });

  jest.setTimeout(30_000);
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120_000);
  beforeEach(async () => {
    [lines, read, node] = [[], [], new Map()];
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
    const using = sources(src).filter((f) => f.endsWith('.ts') && /from '[^']*\/recalculate-static-flags'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(src, f));
    expect(using.sort()).toEqual(['__integration_tests__/recalculate-static-flags.test.ts', 'tasks/_ordpool/recalculate-static-flags.test.ts']);
  });

  test('corrects both directions, logs the row, and the way back restores every character', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS], [ORDINARY, ORDINARY_FLAGS], [STACK_ITEM, STACK_ITEM_FLAGS & ~F.nonstandard]]);
    await store(HEIGHT + 1, [[ORDINARY, ORDINARY_FLAGS]]);
    const before = await rows();
    const file = newLog();

    expect(await run({ end: HEIGHT + 1, flagLog: file })).toEqual({ result: 'complete', counts: { ...NONE, transactions: 4, changedRows: 1, unchangedRows: 1, deviations: { [ANCHOR_REASON]: at(1), [STACK_REASON]: at(1) } } });
    const after = textOf([[ANCHOR, ANCHOR_FLAGS & ~F.nonstandard], [ORDINARY, ORDINARY_FLAGS], [STACK_ITEM, STACK_ITEM_FLAGS]]);
    expect(await rows()).toEqual([{ id: hashOf(HEIGHT), transactions: after, version: 6 }, before[1]]);
    const entries: FlagLogEntry[] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(entries).toEqual([{
      height: HEIGHT, hash: hashOf(HEIGHT), from: 6, to: 6, before: sha256(before[0].transactions), after: sha256(after),
      changes: [[ANCHOR.txid, `${ANCHOR_FLAGS}`, `${ANCHOR_FLAGS & ~F.nonstandard}`], [STACK_ITEM.txid, `${STACK_ITEM_FLAGS & ~F.nonstandard}`, `${STACK_ITEM_FLAGS}`]],
    }]);

    // The same command again finds nothing to do.
    expect((await run({ end: HEIGHT + 1, flagLog: file })).counts).toEqual({ ...NONE, transactions: 4, unchangedRows: 2 });

    // The way back waits until the backend has stored the newest block.
    const newest = { hash: 'f'.repeat(64), height: 999_999 };
    await DB.query('INSERT INTO ordpool_stats_skipped (hash, height, last_error) VALUES (?, ?, ?)', [newest.hash, newest.height, 'test']);
    await DB.query(`INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, '[]', 6)`, [newest.height, newest.hash]);
    const flagLog = await FlagLogReader.open(file);
    const said: string[] = [];
    try {
      await new Recalculation({ kind: 'flags-undo', write: true, heights: [HEIGHT], listed: new Set(), pauseMs: 0, dailyPause: DAILY_PAUSE, minFreeBytes: 0, diskPath: '/', flagLog: file }, {
        readBlock: () => { throw new Error('the way back reads no block'); }, newestBlock: async () => newest, freeBytes: async () => 400e9, now: NOW, flagLog, log: (line) => said.push(line),
      }, new AbortController().signal).run();
    } finally {
      await flagLog.close();
      await lockIsFree();
      await DB.query('DELETE FROM blocks_summaries WHERE id = ?', [newest.hash]);
    }
    expect(said).toContain('1 restored, 0 skipped, 0 built anew by the backend, 0 without a row');
    expect(await rows()).toEqual(before);
  });

  test('corrects the flags of BITS only and counts the others', async () => {
    const { tx, storedFlags } = real.widerCoinjoin;
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS], [tx, BigInt(storedFlags)]]);
    const deviations = { [ANCHOR_REASON]: at(1), 'coinjoin set: wider coinjoin rule': at(1) };
    expect(await run({ bits: ['coinjoin'] })).toEqual({ result: 'complete', counts: { ...NONE, transactions: 2, changedRows: 1, deviations } });
    expect((await rows())[0].transactions).toBe(textOf([[ANCHOR, ANCHOR_FLAGS], [tx, BigInt(storedFlags) & ~F.coinjoin]]));
    expect((await run({ bits: ['v1'] })).counts).toEqual({ ...NONE, transactions: 2, unchangedRows: 1, deviations: { [ANCHOR_REASON]: at(1) } });
  });

  test('a block with one unexplained deviation stays as it is, is named, and the run fails at its end', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS], [ORDINARY, ORDINARY_FLAGS | F.annex]]);
    await store(HEIGHT + 1, [[ANCHOR, ANCHOR_FLAGS]]);
    const before = await rows();
    const { failed, counts } = await run({ end: HEIGHT + 1 });
    expect(failed).toMatch(/^1 blocks with an unexplained deviation, 0 unreadable rows and 0 blocks with another multisig are left as they are, 2 of 2 blocks/);
    expect(counts).toEqual({ ...NONE, transactions: 3, changedRows: 1, unexplained: 1, deviations: { [ANCHOR_REASON]: at(2, HEIGHT, HEIGHT + 1), 'annex set: unexplained': at(1) } });
    expect(lines).toContain(`block ${HEIGHT} ${hashOf(HEIGHT)}: UNEXPLAINED ${ORDINARY.txid} annex set`);
    expect(await rows()).toEqual([before[0], { ...before[1], transactions: textOf([[ANCHOR, ANCHOR_FLAGS & ~F.nonstandard]]) }]);
  });

  test('a block whose server calls an unknown script multisig stays as it is, and the run fails', async () => {
    const odd = { ...structuredClone(ANCHOR), txid: 'ab'.repeat(32) };
    odd.vout[0] = { ...odd.vout[0], scriptpubkey: '0102ae', scriptpubkey_type: 'multisig' };
    // Stored as this server would make the backend compute it, so that nothing but the script itself speaks against the block.
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS], [odd, (ANCHOR_FLAGS & ~F.op_return) | F.p2ms | F.fake_pubkey]]);
    const before = await rows();
    const { failed, counts } = await run();
    expect(failed).toContain('and 1 blocks with another multisig are left as they are');
    expect(counts).toEqual({ ...NONE, transactions: 2, otherMultisig: 1, deviations: { [ANCHOR_REASON]: at(1) } });
    expect(lines).toContain(`block ${HEIGHT} ${hashOf(HEIGHT)}: ${odd.txid} has the script 0102ae, which only one of the esplora server and Bitcoin Core calls multisig`);
    expect(await rows()).toEqual(before);
  });

  test('a comparison counts the same, writes nothing and goes on beside a run that writes', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS], [ORDINARY, ORDINARY_FLAGS]]);
    const before = await rows();
    let beside: string | undefined;
    const compare = programOf({ ...OPTIONS, ...COMPARE }, null);
    // While the outer run holds the lock, a second one is refused and a comparison is not.
    const { counts } = await run({ write: false, control: [HEIGHT] }, { readBlockTransactions: async (hash) => {
      beside = await compare.run();
      await expect(programOf({ ...OPTIONS, write: false }, null).run()).rejects.toThrow('another recalculation is running');
      return structuredClone(node.get(hash) ?? []);
    } });
    expect(beside).toBe('complete');
    expect(compare.counts).toEqual({ ...NONE, transactions: 2, changedRows: 1, deviations: { [ANCHOR_REASON]: at(1) } });
    expect(counts).toEqual(compare.counts);
    expect(await rows()).toEqual(before);
  });

  test('a sample reads its heights only', async () => {
    for (let i = 0; i < 5; i++) { await store(HEIGHT + i, [[ORDINARY, ORDINARY_FLAGS]]); }
    expect((await run({ ...COMPARE, sample: 3, end: HEIGHT + 4 })).counts).toEqual({ ...NONE, transactions: 3, unchangedRows: 3 });
    expect(read).toEqual([0, 2, 4].map((i) => hashOf(HEIGHT + i)));
  });

  describe('heights without a stored block', () => {
    beforeEach(async () => { for (const i of [0, 1, 5, 6, 8]) { await store(HEIGHT + i, [[ORDINARY, ORDINARY_FLAGS]]); } });
    const RANGE = { start: HEIGHT - 1, end: HEIGHT + 9 };

    test('a comparison leaves them out and names their number at its end', async () => {
      expect(await run({ ...COMPARE, ...RANGE })).toEqual({ result: 'complete', counts: { ...NONE, transactions: 5, unchangedRows: 5 } });
      expect(lines[lines.length - 1]).toMatch(new RegExp(`^complete, 5 of 5 blocks, .*, no block is stored at 6 heights between ${HEIGHT - 1} and ${HEIGHT + 9}$`));
    });

    test('a comparison without a gap says nothing about them', async () => {
      await run({ ...COMPARE, end: HEIGHT + 1 });
      expect(lines[lines.length - 1]).toMatch(/^complete, 2 of 2 blocks, .* ms$/);
    });

    test('a sample is spread over the stored blocks, and takes them all when it asks for more', async () => {
      await run({ ...COMPARE, ...RANGE, sample: 3 });
      expect(read).toEqual([0, 5, 8].map((i) => hashOf(HEIGHT + i)));
      read = [];
      await run({ ...COMPARE, ...RANGE, sample: 6 });
      expect(read).toEqual([0, 1, 5, 6, 8].map((i) => hashOf(HEIGHT + i)));
    });

    test('a comparison ends when the range holds no stored block at all', async () => {
      expect((await run({ ...COMPARE, start: HEIGHT + 2, end: HEIGHT + 4 })).failed).toBe(`no block is stored at 3 heights, the first is ${HEIGHT + 2}`);
    });

    test.each([['dry run', { write: false, control: [HEIGHT] }], ['write run', {}]])('a %s ends before it reads a block', async (_name, options) => {
      expect((await run({ ...options, ...RANGE })).failed).toBe(`no block is stored at 6 heights, the first is ${HEIGHT - 1}`);
      expect(read).toEqual([]);
    });

    test('HEIGHTS_FILE: only its heights are visited, corrected and logged, and a gap elsewhere does not matter', async () => {
      await DB.query('UPDATE blocks_summaries SET transactions = ?', [textOf([[ORDINARY, ORDINARY_FLAGS | F.coinjoin]])]);
      for (const i of [11, 12, 14]) { await store(HEIGHT + i, [[ANCHOR, ANCHOR_FLAGS]]); }
      const [before, file] = [await rows(), newLog()];
      const listed = { start: HEIGHT - 1, end: HEIGHT + 15, heights: new Set([HEIGHT + 14, HEIGHT + 11]) };
      expect(await run({ ...listed, write: false, control: [HEIGHT + 14] })).toMatchObject({ result: 'complete', counts: { changedRows: 2 } });
      expect(await rows()).toEqual(before);

      read = [];
      const counts = { ...NONE, transactions: 2, changedRows: 2, deviations: { [ANCHOR_REASON]: at(2, HEIGHT + 11, HEIGHT + 14) } };
      expect(await run({ ...listed, flagLog: file })).toEqual({ result: 'complete', counts });
      expect(read).toEqual([11, 14].map((i) => hashOf(HEIGHT + i)));
      expect(lines).toContainEqual(expect.stringMatching(/^write, heights .*, 2 blocks, blocks_summaries, only the heights of HEIGHTS_FILE, transactions from esplora/));
      const corrected = textOf([[ANCHOR, ANCHOR_FLAGS & ~F.nonstandard]]);
      expect(await rows()).toEqual(before.map((row) => [11, 14].map((i) => hashOf(HEIGHT + i)).includes(row.id) ? { ...row, transactions: corrected } : row));
      expect(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).height)).toEqual([HEIGHT + 11, HEIGHT + 14]);
    });

    test.each([['dry run', { write: false, control: [HEIGHT] }], ['write run', {}]])('HEIGHTS_FILE: a %s ends before it reads a block when no block is stored at one of its heights', async (_name, options) => {
      await DB.query('UPDATE blocks SET stale = 1 WHERE height = ?', [HEIGHT + 8]);
      const before = await rows();
      expect((await run({ ...options, ...RANGE, heights: new Set([HEIGHT, HEIGHT + 3, HEIGHT + 8]) })).failed).toBe(`no block is stored at 2 heights, the first is ${HEIGHT + 3}`);
      expect(read).toEqual([]);
      expect(await rows()).toEqual(before);
    });
  });

  test('a dry run rolls back, and fails where CONTROL names a block without a wrong flag', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS]]);
    await store(HEIGHT + 1, [[ORDINARY, ORDINARY_FLAGS]]);
    const before = await rows();
    expect(await run({ write: false, control: [HEIGHT] })).toMatchObject({ result: 'complete', counts: { changedRows: 1 } });
    expect((await run({ write: false, end: HEIGHT + 1, control: [HEIGHT, HEIGHT + 1] })).failed).toContain(`no wrong flag of BITS found at ${HEIGHT + 1}, which CONTROL names`);
    expect(await rows()).toEqual(before);
  });

  test('asks the node nothing about a block without a row or with one the backend computes anew', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS]], { version: 4 });
    await store(HEIGHT + 1, [[ANCHOR, ANCHOR_FLAGS]], { text: null });
    expect(await run({ end: HEIGHT + 1 })).toEqual({ result: 'complete', counts: { ...NONE, leftToBackend: 1, withoutRow: 1 } });
    expect(read).toEqual([]);
  });

  test.each<[string, string]>([
    ['another text than the backend writes', ` ${textOf([[ANCHOR, ANCHOR_FLAGS]])}`],
    ['another transaction than the block', textOf([[ORDINARY, ANCHOR_FLAGS]])],
    ['one transaction more than the block', textOf([[ANCHOR, ANCHOR_FLAGS], [ORDINARY, ORDINARY_FLAGS]])],
  ])('a row with %s stays as it is, and the run fails', async (_name, text) => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS]], { text });
    const { failed, counts } = await run();
    expect(failed).toContain('1 unreadable rows');
    expect(counts).toEqual({ ...NONE, unreadable: 1 });
    expect((await rows())[0].transactions).toBe(text);
  });

  test('ends when the node leaves out an output that is spent', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS]]);
    const tx = structuredClone(ANCHOR);
    (tx.vin[0] as { prevout: unknown }).prevout = null;
    node.set(hashOf(HEIGHT), [tx]);
    expect((await run()).failed).toContain(`the node gives ${ANCHOR.txid} without an output it spends`);
    expect((await rows())[0].transactions).toBe(textOf([[ANCHOR, ANCHOR_FLAGS]]));
  });

  test('a signal stops it before the write, and what the backend stores meanwhile is kept', async () => {
    await store(HEIGHT, [[ANCHOR, ANCHOR_FLAGS]]);
    const stop = new AbortController();
    expect((await run({}, { readBlockTransactions: async () => { stop.abort(); return [structuredClone(ANCHOR)]; } }, stop)).result).toBe('stopped');
    expect((await rows())[0].transactions).toBe(textOf([[ANCHOR, ANCHOR_FLAGS]]));

    await run({}, { readBlockTransactions: async () => {
      await DB.query('UPDATE blocks_summaries SET transactions = ?', [textOf([[ANCHOR, ANCHOR_FLAGS | F.ordpool_cat21]])]);
      return [structuredClone(ANCHOR)];
    } });
    expect((await rows())[0].transactions).toBe(textOf([[ANCHOR, (ANCHOR_FLAGS | F.ordpool_cat21) & ~F.nonstandard]]));
  });
});
