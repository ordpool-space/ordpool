import {
  convertVerboseBlockToSimplePlus,
  DigitalArtifactAnalyserService,
  getFirstInscriptionHeight,
  OrdpoolStats,
  OrdpoolTransactionFlags,
  TransactionSimplePlus,
} from 'ordpool-parser';
import { PoolConnection } from 'mysql2/promise';
import { RowDataPacket } from 'mysql2/typings/mysql';

import { findDayDifferences, rebuildDay } from '../../api/explorer/_ordpool/ordpool-stats-daily';
import ordpoolOtsTxidSet from '../../api/ordpool-ots-txid-set';
import { ORDPOOL_PARSER_FLAG_GENERATION, RECALCULATED_FLAG_GENERATION } from '../../api/ordpool-parser-flag-version';
import config from '../../config';
import DB, { TransactionQuery } from '../../database';
import ordpoolBlocksRepository, { ORDPOOL_SATELLITE_TABLES, ORDPOOL_STATS_COLUMNS } from '../../repositories/OrdpoolBlocksRepository';

export type RecalculationKind = 'statistics' | 'flags';

/** Two times of day, `hh:mm` in Berlin time; `from` belongs to the pause, `to` no longer. */
export interface DailyPause { from: string; to: string }

export interface RecalculationOptions {
  kind: RecalculationKind;
  /** false: every transaction is rolled back after it was written and compared. */
  write: boolean;
  /** Ascending, each height once. */
  heights: number[];
  /** The heights that come from the list, for the two durations in the log. */
  listed: ReadonlySet<number>;
  pauseMs: number;
  dailyPause: DailyPause;
  minFreeBytes: number;
  diskPath: string;
}

/** What the run needs from outside the database. */
export interface RecalculationSources {
  /** `getblock <hash> 2` of Bitcoin Core. */
  readBlock(hash: string): Promise<Parameters<typeof convertVerboseBlockToSimplePlus>[0]>;
  /** The tip of Bitcoin Core. */
  newestBlock(): Promise<{ hash: string; height: number }>;
  freeBytes(path: string): Promise<number>;
  now(): Date;
  log(line: string): void;
}

interface OpenBlock { hash: string; height: number; version: number | null }

/** The version a block has once it is recalculated; one place per kind. */
export const TARGET_VERSION: Record<RecalculationKind, () => number> = {
  statistics: () => DigitalArtifactAnalyserService.version,
  flags: () => RECALCULATED_FLAG_GENERATION,
};

/** Every bit that belongs to ordpool-parser; the others are mempool's and stay as they are stored. */
const ORDPOOL_BITS = Object.values(OrdpoolTransactionFlags).reduce((all, bit) => all | bit, 0n);

/** A block of the node takes seconds; a node that has not answered after this long is in trouble. */
const READ_TIMEOUT_MS = 2 * 60 * 1000;

/** The backend stores a new block within minutes. One that is still missing after this long needs a person. */
const MAX_WAIT_MS = 30 * 60 * 1000;
const WAIT_LINE_EVERY_MS = 5 * 60 * 1000;

/** How long the run has waited for one thing. Only the time between two calls of `waiting` counts. */
export class WaitClock {
  private waitedMs = 0;
  private linesWritten = 0;
  private last: number | null = null;

  constructor(private readonly log: (line: string) => void) {}

  /** The run waits for something else from now on. */
  restart(): void {
    this.waitedMs = 0;
    this.linesWritten = 0;
    this.last = null;
  }

  /** The time until the next call of `waiting` does not count. */
  interrupt(): void { this.last = null; }

  /** Writes a line every five minutes and ends the run after thirty. `what` and `progress` say for what and how far the run got. */
  waiting(what: string, progress: string, now: Date): void {
    if (this.last !== null) { this.waitedMs += now.getTime() - this.last; }
    this.last = now.getTime();
    const minutes = Math.floor(this.waitedMs / 60_000);
    if (this.waitedMs >= MAX_WAIT_MS) { throw new Error(`waited ${minutes} minutes for ${what}. ${progress}. The same command goes on from here`); }
    const lines = Math.floor(this.waitedMs / WAIT_LINE_EVERY_MS);
    if (lines > this.linesWritten) {
      this.linesWritten = lines;
      this.log(`waiting for ${minutes} minutes for ${what}. ${progress}`);
    }
  }
}

/** A pause whose end is the earlier time of day goes past midnight. */
export function isPaused({ from, to }: DailyPause, now: Date): boolean {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return from < to ? time >= from && time < to : time >= from || time < to;
}

/**
 * Transaction 8114d009... of block 804714 without what the parser does not
 * read. Its Counterparty message sits in the input script, which a parser that
 * only reads the outputs takes for another one.
 */
const PROOF_TX: TransactionSimplePlus = {
  txid: '8114d00931f5922168514f30868986663a7bc374fa910456fb944adf0a21471b',
  locktime: 0,
  vin: [{
    txid: 'd869e3cf0c6ec326a20d289ff3f0f1bd6a092cae56a2f5b021eeaf1cf1b27ab6',
    scriptsig: '47304402207a56c2b9156ad33ca2e3a7da125583765bcb628d101d20bf6ccb86516b57aeb20220275670070131542bb55455f57b3760974534b253fe348087ad077271e4fb6abd014d4e014d2201434e54525052545903000100b36268a97ce005d4c977ab7530d3c683cbf3e90c40000012ba7330d0400000000000000060200000005c33ba41200000000000000030100000c12c6458ab40000000000000001808000003b70f4022c0000000000000000c040000346dde4620c800000000000000060200000125a766724c000000000000000301002760a159927ee40000000000000001808000c1dbf92e14650000000000000000c04009d82ba757e270c00000000000000060200000125a83b5fe400000000000000030100000092d43ca93100000000000000018080000df96c25080a0000000000000000c04001a1beba1b6bdfc000000000000000602000f38fd5d6a430a00000000000000030100079c7f1194d3080000000000000001800075210350552b450b8b3ff5e971769f2b8166f217c66399e9af61188910b8c2b7c4c333ad0075740087',
  }],
  vout: [{ value: 0, scriptpubkey: '6a0ca6731cb76c3dd778f9bb376e', scriptpubkey_type: 'op_return' }],
  status: { block_height: 804714 },
} as TransactionSimplePlus;

async function analyseBlock(transactions: TransactionSimplePlus[]): Promise<OrdpoolStats> {
  const failures: string[] = [];
  const stats = await DigitalArtifactAnalyserService.analyseTransactions(transactions, { onArtifactError: (e) => failures.push(`${e.txid}: ${e.error}`) });
  if (failures.length) { throw new Error(`the parser failed on ${failures.length} artifacts, first ${failures[0]}`); }
  return stats;
}

/** The ordpool bits of every transaction, by txid. */
async function flagsOf(transactions: TransactionSimplePlus[]): Promise<Map<string, bigint>> {
  const flags = new Map<string, bigint>();
  const failures: string[] = [];
  for (const tx of transactions) {
    flags.set(tx.txid, await DigitalArtifactAnalyserService.analyseTransaction(tx, 0n, { onArtifactError: (e) => failures.push(`${e.txid}: ${e.error}`) }));
  }
  if (failures.length) { throw new Error(`the parser failed on ${failures.length} artifacts, first ${failures[0]}`); }
  return flags;
}

/** The value MariaDB keeps for what the insert hands over. */
function storedValue(column: typeof ORDPOOL_STATS_COLUMNS[number], stats: OrdpoolStats): unknown {
  const value = column.val(stats) ?? null;
  if (typeof value === 'string' && column.placeholder) { return [...value].slice(0, 20).join(''); }
  // The averages are kept in whole bytes.
  if (typeof value === 'number' && column.col.includes('_average_')) { return Math.round(value); }
  return value;
}

/**
 * One run over the given blocks. Everything happens on one database
 * connection that holds the lock of the run: no second run starts beside it,
 * the lock is gone when the process is, and when the connection breaks, the
 * open block is undone and the run ends.
 *
 * It ends itself, with the open block rolled back, when
 * - the parser of this build does not read a known transaction correctly,
 * - a height has no block, or a block cannot be read, computed or written,
 * - the statistics read back are not the ones that were computed,
 * - the CAT-21 mints of the block would change,
 * - a stored summary does not hold exactly the transactions of the block,
 * - a daily row does not agree with its blocks,
 * - the backend gave up on a block (ordpool_stats_skipped grew),
 * - the backend has not stored a new block after 30 minutes, the daily pause
 *   not counted,
 * - the free disk space falls below the limit.
 */
export class Recalculation {
  private connection!: PoolConnection;
  private readonly firstHeight = getFirstInscriptionHeight(config.MEMPOOL.NETWORK);

  constructor(
    private readonly options: RecalculationOptions,
    private readonly sources: RecalculationSources,
    private readonly stop: AbortSignal,
  ) {}

  async run(): Promise<'complete' | 'stopped'> {
    this.connection = await (await DB.getPool()).getConnection();
    try {
      const [lock] = await this.query<RowDataPacket[]>(`SELECT GET_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation'), 0) AS got`);
      if (lock.got !== 1) { throw new Error('another recalculation is running'); }
      return await this.runLocked();
    } finally {
      // Ends an open transaction and frees the lock, also where the server no longer answers.
      this.connection.destroy();
    }
  }

  private async runLocked(): Promise<'complete' | 'stopped'> {
    const { kind, write, heights, listed, pauseMs, dailyPause, minFreeBytes, diskPath } = this.options;
    const { log } = this.sources;
    const target = TARGET_VERSION[kind]();
    await this.proveParser();
    if (kind === 'flags') { await ordpoolOtsTxidSet.bootstrap(); }

    const blocks = await this.selectBlocks();
    const open = blocks.filter((b) => b.version !== null && b.version < target && (kind === 'statistics' || b.version >= ORDPOOL_PARSER_FLAG_GENERATION));
    const done = blocks.filter((b) => b.version !== null && b.version >= target);
    const known = new Set([...open, ...done]);
    const left = blocks.filter((b) => !known.has(b));
    log(`${write ? 'write' : 'dry run'}, ${kind}, target version ${target}: ${heights.length} heights, ${open.length} to do, ${done.length} already done, ${left.length} left to the backend, pause ${pauseMs} ms and from ${dailyPause.from} to ${dailyPause.to}, at least ${minFreeBytes / 1e9} GB free on ${diskPath}`);
    if (left.length) { log(`left to the backend, nothing current is stored: ${left.map((b) => b.height).join(' ')}`); }

    const skippedBefore = await this.skippedCount();
    const totals = { list: { blocks: 0, ms: 0 }, range: { blocks: 0, ms: 0 } };
    const started = Date.now();
    const summary = (): string => `${kind}: list ${totals.list.blocks} blocks in ${totals.list.ms} ms, range ${totals.range.blocks} blocks in ${totals.range.ms} ms, ${Date.now() - started} ms with pauses`;

    let last = 'none';
    const progress = (): string => `${totals.list.blocks + totals.range.blocks} of ${open.length} blocks done, the last one ${last}, ${summary()}`;

    for (const block of open) {
      if (!await this.mayContinue(progress)) { log(`stopped, ${summary()}`); return 'stopped'; }
      const free = await this.sources.freeBytes(diskPath);
      if (free < minFreeBytes) { throw new Error(`only ${(free / 1e9).toFixed(1)} GB free on ${diskPath}, ${summary()}`); }
      if (await this.skippedCount() > skippedBefore) { throw new Error(`the backend gave up on a block, see ordpool_stats_skipped, ${summary()}`); }

      const t0 = Date.now();
      let result: string | null;
      try {
        result = kind === 'statistics' ? await this.recalculateStatistics(block) : await this.recalculateFlags(block);
      } catch (e) {
        throw new Error(`block ${block.height} ${block.hash}: ${e instanceof Error ? e.message : e}. ${summary()}`);
      }
      if (result === null) { log(`stopped, ${summary()}`); return 'stopped'; }
      const ms = Date.now() - t0;
      const group = listed.has(block.height) ? 'list' : 'range';
      totals[group].blocks++;
      totals[group].ms += ms;
      last = `${block.height}`;
      log(`block ${block.height} ${group} ${ms} ms: ${result}`);
      await this.pause(pauseMs);
    }

    if (kind === 'statistics' && write && !await this.rebuildDays(progress)) { log(`stopped, ${summary()}`); return 'stopped'; }
    log(`complete, ${summary()}`);
    return 'complete';
  }

  /** The running code has to contain the parser whose numbers were approved. */
  private async proveParser(): Promise<void> {
    const [message] = (await analyseBlock([PROOF_TX])).counterparty.counterpartyMessages;
    if (message?.messageType !== 'mpma' || message.encoding !== 'p2sh') {
      throw new Error(`the parser of this build reads ${PROOF_TX.txid} as ${message?.messageType} (${message?.encoding}), not as mpma (p2sh)`);
    }
  }

  /** The blocks of the best chain at the wanted heights, with the version stored for them (null: no row). */
  private async selectBlocks(): Promise<OpenBlock[]> {
    const [versionColumn, table, key] = this.options.kind === 'statistics' ? ['analyser_version', 'ordpool_stats', 'hash'] : ['version', 'blocks_summaries', 'id'];
    const blocks: OpenBlock[] = [];
    for (let i = 0; i < this.options.heights.length; i += 1000) {
      const heights = this.options.heights.slice(i, i + 1000);
      const rows = await this.query<RowDataPacket[]>(`
        SELECT b.hash, b.height, s.${versionColumn} AS version
        FROM blocks b LEFT JOIN ${table} s ON s.${key} = b.hash
        WHERE b.stale = 0 AND b.height IN (?) ORDER BY b.height`, [heights]);
      const found = new Set(rows.map((r) => r.height));
      const missing = heights.filter((h) => !found.has(h));
      if (missing.length) { throw new Error(`no block is stored at ${missing.join(' ')}`); }
      blocks.push(...rows as unknown as OpenBlock[]);
    }
    return blocks;
  }

  /**
   * Waits for the end of the daily pause and for the backend to store the
   * newest block. False: a signal came. The clock runs on the first block that
   * is missing: a backend that stores nothing is not excused by the next block
   * the node finds, and one that catches up block by block is not cut off.
   */
  private async mayContinue(progress: () => string): Promise<boolean> {
    const clock = new WaitClock(this.sources.log);
    let awaited: { hash: string; height: number } | null = null;
    let announced = '';
    const announce = (reason: string): void => {
      if (reason !== announced) { this.sources.log(`waiting for ${reason}`); }
      announced = reason;
    };
    for (;;) {
      if (this.stop.aborted) { return false; }
      if (isPaused(this.options.dailyPause, this.sources.now())) {
        clock.interrupt();
        announce(`the end of the daily pause at ${this.options.dailyPause.to}`);
      } else {
        const newest = await this.sources.newestBlock();
        const missing = await this.missingTables(newest.hash);
        if (!missing.length) {
          if (announced) { this.sources.log('continuing'); }
          return true;
        }
        let tables: string[] = awaited ? await this.missingTables(awaited.hash) : [];
        if (!awaited || !tables.length) {
          awaited = newest;
          tables = missing;
          clock.restart();
        }
        const what = `the backend to store block ${awaited.height} ${awaited.hash} in ${tables.join(' and ')}`;
        announce(what);
        clock.waiting(what, progress(), this.sources.now());
      }
      await this.pause(5000);
    }
  }

  /** The tables in which the backend has not stored a block yet. */
  private async missingTables(hash: string): Promise<string[]> {
    const [row] = await this.query<RowDataPacket[]>(`
      SELECT (EXISTS (SELECT 1 FROM ordpool_stats WHERE hash = ?) OR EXISTS (SELECT 1 FROM ordpool_stats_skipped WHERE hash = ?)) AS stats,
        EXISTS (SELECT 1 FROM blocks_summaries WHERE id = ?) AS summary`, [hash, hash, hash]);
    return [
      ...(row.stats === 1 ? [] : ['ordpool_stats']),
      ...(row.summary === 1 || this.options.kind === 'statistics' ? [] : ['blocks_summaries']),
    ];
  }

  private async skippedCount(): Promise<number> {
    const [row] = await this.query<RowDataPacket[]>('SELECT COUNT(*) AS c FROM ordpool_stats_skipped');
    return row.c;
  }

  /** Reads a block of the node. Null: a signal came first. */
  private async readBlock({ hash, height }: OpenBlock): Promise<TransactionSimplePlus[] | null> {
    let timer: NodeJS.Timeout | undefined;
    let onStop: () => void = () => undefined;
    try {
      const block = await Promise.race([
        this.sources.readBlock(hash),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`the node did not answer within ${READ_TIMEOUT_MS} ms`)), READ_TIMEOUT_MS); }),
        new Promise<null>((resolve) => { onStop = () => resolve(null); this.stop.addEventListener('abort', onStop); }),
      ]);
      if (block === null || this.stop.aborted) { return null; }
      if (block.hash !== hash || block.height !== height) { throw new Error(`the node answered with block ${block.height} ${block.hash}`); }
      return convertVerboseBlockToSimplePlus(block);
    } finally {
      clearTimeout(timer);
      this.stop.removeEventListener('abort', onStop);
    }
  }

  private async recalculateStatistics(block: OpenBlock): Promise<string | null> {
    const { hash, height } = block;
    const transactions = await this.readBlock(block);
    if (!transactions) { return null; }
    const stats = await analyseBlock(transactions);

    return this.transaction(async (query) => {
      if (!await this.isInBestChain(query, hash)) { return 'left alone, no longer in the best chain'; }
      const [before] = await query<RowDataPacket[]>('SELECT * FROM ordpool_stats WHERE hash = ? FOR UPDATE', [hash]);
      if (!before || before.analyser_version >= stats.version) { return 'left alone, the backend wrote it in the meantime'; }
      const cats = (): Promise<RowDataPacket[]> => query<RowDataPacket[]>('SELECT * FROM ordpool_stats_cat21_mint WHERE hash = ? ORDER BY tx_index', [hash]);
      const withoutId = (rows: RowDataPacket[]): string => JSON.stringify(rows.map(({ id: _id, ...row }) => row));
      const catsBefore = withoutId(await cats());
      const rowsBefore = await this.countSatelliteRows(query, hash);

      await ordpoolBlocksRepository.writeBlockOrdpoolStats(query, hash, height, stats);

      const catsAfter = withoutId(await cats());
      if (catsAfter !== catsBefore) { throw new Error(`the CAT-21 mints would change from ${catsBefore} to ${catsAfter}`); }
      const [after] = await query<RowDataPacket[]>('SELECT * FROM ordpool_stats WHERE hash = ?', [hash]);
      const wrong = ORDPOOL_STATS_COLUMNS.filter((c) => after[c.col] !== storedValue(c, stats));
      if (wrong.length) { throw new Error(`read back differently: ${wrong.map((c) => `${c.col} ${after[c.col]}, computed ${storedValue(c, stats)}`).join('; ')}`); }
      const rowsAfter = await this.countSatelliteRows(query, hash);
      const expected = expectedSatelliteRows(stats);
      for (const table of ORDPOOL_SATELLITE_TABLES) {
        if (rowsAfter[table] !== expected[table]) { throw new Error(`${table} holds ${rowsAfter[table]} rows, computed ${expected[table]}`); }
      }

      const changes = [
        ...ORDPOOL_STATS_COLUMNS.filter((c) => c.col !== 'analyser_version' && before[c.col] !== after[c.col]).map((c) => `${c.col} ${before[c.col]} -> ${after[c.col]}`),
        ...ORDPOOL_SATELLITE_TABLES.filter((t) => rowsBefore[t] !== rowsAfter[t]).map((t) => `${t} ${rowsBefore[t]} -> ${rowsAfter[t]} rows`),
      ];
      return `version ${before.analyser_version} -> ${after.analyser_version}, ${transactions.length} txs, ${changes.length ? changes.join(', ') : 'no value changed'}`;
    });
  }

  private async countSatelliteRows(query: TransactionQuery, hash: string): Promise<Record<string, number>> {
    const [row] = await query<RowDataPacket[]>(`SELECT ${ORDPOOL_SATELLITE_TABLES.map((t) => `(SELECT COUNT(*) FROM ${t} WHERE hash = ?) AS ${t}`).join(', ')}`, ORDPOOL_SATELLITE_TABLES.map(() => hash));
    return row as unknown as Record<string, number>;
  }

  /**
   * Replaces only the ordpool bits of each stored transaction. Fee rate, time
   * and mempool's own flags stay as they are stored. The row is locked from the
   * read to the write, so nothing the backend stores in between is lost.
   */
  private async recalculateFlags(block: OpenBlock): Promise<string | null> {
    const { hash } = block;
    const transactions = await this.readBlock(block);
    if (!transactions) { return null; }
    const flags = await flagsOf(transactions);

    return this.transaction(async (query) => {
      if (!await this.isInBestChain(query, hash)) { return 'left alone, no longer in the best chain'; }
      const [row] = await query<RowDataPacket[]>('SELECT transactions, version FROM blocks_summaries WHERE id = ? FOR UPDATE', [hash]);
      if (!row || row.version >= RECALCULATED_FLAG_GENERATION) { return 'left alone, it was written in the meantime'; }
      const stored = JSON.parse(row.transactions) as { txid: string; flags: string | number }[];
      if (JSON.stringify(stored) !== row.transactions) { throw new Error('the stored summary would not be written back unchanged'); }
      const txids = new Set(stored.map((tx) => tx.txid));
      if (stored.length !== transactions.length || txids.size !== flags.size || [...txids].some((txid) => !flags.has(txid))) {
        throw new Error(`the stored summary holds ${stored.length} transactions, not the ${transactions.length} of the block`);
      }

      let changed = 0;
      for (const tx of stored) {
        const old = BigInt(tx.flags);
        const ots = old & OrdpoolTransactionFlags.ordpool_ots || (ordpoolOtsTxidSet.has(tx.txid) ? OrdpoolTransactionFlags.ordpool_ots : 0n);
        const next = old & ~ORDPOOL_BITS | (flags.get(tx.txid) as bigint) | ots;
        if (next !== old) {
          tx.flags = next.toString();
          changed++;
        }
      }
      const text = JSON.stringify(stored);
      await query('UPDATE blocks_summaries SET transactions = ?, version = ? WHERE id = ?', [text, RECALCULATED_FLAG_GENERATION, hash]);
      const [after] = await query<RowDataPacket[]>('SELECT transactions, version FROM blocks_summaries WHERE id = ?', [hash]);
      if (after.transactions !== text || after.version !== RECALCULATED_FLAG_GENERATION) { throw new Error('the summary reads back differently'); }
      return `version ${row.version} -> ${after.version}, ${stored.length} txs, ${changed} with other flags`;
    });
  }

  /** A block can leave the best chain while it is computed. The shared lock keeps it as it is until the commit. */
  private async isInBestChain(query: TransactionQuery, hash: string): Promise<boolean> {
    const [row] = await query<RowDataPacket[]>('SELECT stale FROM blocks WHERE hash = ? LOCK IN SHARE MODE', [hash]);
    return row?.stale === 0;
  }

  /**
   * Builds the daily rows of all days the heights lie on, also of those whose
   * blocks an earlier part of the run wrote. False: a signal came.
   */
  private async rebuildDays(progress: () => string): Promise<boolean> {
    const days = new Set<string>();
    for (let i = 0; i < this.options.heights.length; i += 1000) {
      const rows = await this.query<RowDataPacket[]>(`SELECT DISTINCT DATE_FORMAT(blockTimestamp, '%Y-%m-%d') AS day FROM blocks WHERE stale = 0 AND height IN (?)`, [this.options.heights.slice(i, i + 1000)]);
      rows.forEach((r) => days.add(r.day));
    }
    const t0 = Date.now();
    let built = 0;
    for (const day of [...days].sort()) {
      if (!await this.mayContinue(() => `${progress()}, daily rows of ${built} of ${days.size} days built`)) { return false; }
      await this.transaction(async (query) => {
        await rebuildDay(query, day, this.firstHeight);
        const differences = await findDayDifferences(query, day, this.firstHeight);
        if (differences.length) { throw new Error(`the daily rows of ${day} do not agree with the blocks: ${differences.join('; ')}`); }
      });
      built++;
    }
    this.sources.log(`daily rows of ${days.size} days built and compared with their blocks in ${Date.now() - t0} ms`);
    return true;
  }

  private readonly query: TransactionQuery = async (sql, params) =>
    (await this.connection.query({ sql, timeout: config.DATABASE.TIMEOUT }, params))[0] as never;

  /**
   * One transaction on the connection of the run, at most three times when it
   * meets the backend in a deadlock or waits too long for a row. Any other
   * error ends the run, which closes the connection and thereby undoes it.
   */
  private async transaction<R>(work: (query: TransactionQuery) => Promise<R>): Promise<R> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.query('START TRANSACTION');
        const result = await work(this.query);
        await this.query(this.options.write ? 'COMMIT' : 'ROLLBACK');
        return result;
      } catch (e) {
        const errno = (e as { errno?: number }).errno;
        if ((errno !== 1213 && errno !== 1205) || attempt === 3) { throw e; }
        await this.query('ROLLBACK');
        this.sources.log(`the backend held a row, attempt ${attempt} of 3`);
      }
    }
  }

  /** Ends early when a signal comes. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stop.aborted) { resolve(); return; }
      const end = (): void => { clearTimeout(timer); this.stop.removeEventListener('abort', end); resolve(); };
      const timer = setTimeout(end, ms);
      this.stop.addEventListener('abort', end);
    });
  }
}

/** The rows a block has in each satellite table: one per unique key of the table. */
function expectedSatelliteRows(stats: OrdpoolStats): Record<typeof ORDPOOL_SATELLITE_TABLES[number], number> {
  const distinct = <T>(entries: T[], key: (entry: T) => unknown[]): number => new Set(entries.map((e) => JSON.stringify(key(e)))).size;
  return {
    ordpool_stats_rune_mint: stats.runes.runeMintActivity.length,
    ordpool_stats_brc20_mint: stats.brc20.brc20MintActivity.length,
    ordpool_stats_src20_mint: stats.src20.src20MintActivity.length,
    ordpool_stats_cat21_mint: stats.cat21.cat21MintActivity?.length ?? 0,
    ordpool_stats_rune_etch: distinct(stats.runes.runeEtchAttempts, (e) => [e.runeId ?? e.txId]),
    ordpool_stats_brc20_deploy: distinct(stats.brc20.brc20DeployAttempts, (e) => [e.ticker, e.txId]),
    ordpool_stats_src20_deploy: distinct(stats.src20.src20DeployAttempts, (e) => [e.ticker, e.txId]),
    ordpool_stats_atomical_op: distinct(stats.atomicals.atomicalOps, (e) => [e.txId, e.operation]),
    ordpool_stats_counterparty: distinct(stats.counterparty.counterpartyMessages, (e) => [e.txId]),
  };
}
