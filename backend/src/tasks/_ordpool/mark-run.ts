import * as path from 'path';
import { RowDataPacket } from 'mysql2/typings/mysql';

import { FlagChange, FlagLogTable, FlagLogWriter, FLAG_COLUMNS, sha256, undoChanges } from './flag-log';
import { LockedRun } from './locked-run';
import { DailyPause, isPaused, readDailyPause, readWhole } from './manual-run';

/** The settings of every program that changes flags of stored transactions. */
export interface MarkOptions {
  write: boolean;
  start: number;
  end: number;
  control: number[];
  pauseMs: number;
  dailyPause: DailyPause;
  minFreeBytes: number;
  diskPath: string;
  flagLog: string | null;
}

export interface MarkSources {
  freeBytes(path: string): Promise<number>;
  now(): Date;
  /** Null for a dry run. */
  flagLog: FlagLogWriter | null;
  log(line: string): void;
}

/** A block of the best chain, as the table of the blocks names it. */
export interface StoredBlock { height: number; hash: string }

export type StoredTransaction = { txid: string; flags?: string | number };

/** Every setting is required and none is defaulted. */
export function readMarkOptions(env: NodeJS.ProcessEnv): MarkOptions {
  if (env.MODE !== 'dry-run' && env.MODE !== 'write') { throw new Error(`MODE is neither dry-run nor write: ${env.MODE}`); }
  const write = env.MODE === 'write';
  if (write && !env.FLAG_LOG) { throw new Error('FLAG_LOG is missing'); }
  if (!write && env.FLAG_LOG !== undefined) { throw new Error('MODE=dry-run keeps no log, FLAG_LOG has no meaning'); }
  if (!write && !env.CONTROL) { throw new Error('CONTROL is missing'); }
  if (write && env.CONTROL !== undefined) { throw new Error('CONTROL belongs to a dry run: a run that is continued finds nothing in a block it has done'); }
  const options = readRunOptions(env);
  const control = env.CONTROL ? env.CONTROL.split(',').map((height) => readWhole({ CONTROL: height }, 'CONTROL')) : [];
  const outside = control.filter((height) => height < options.start || height > options.end);
  if (outside.length) { throw new Error(`CONTROL names ${outside.join(' ')}, outside START and END`); }
  return { ...options, write, control, flagLog: env.FLAG_LOG ?? null };
}

/** What a run over a range of blocks needs, whether it writes or only reads. */
export function readRunOptions(env: NodeJS.ProcessEnv): Omit<MarkOptions, 'write' | 'control' | 'flagLog'> {
  if (!env.DISK_PATH) { throw new Error('DISK_PATH is missing'); }
  const start = readWhole(env, 'START');
  const end = readWhole(env, 'END');
  if (start > end) { throw new Error(`START ${start} is above END ${end}`); }
  return {
    start, end,
    pauseMs: readWhole(env, 'PAUSE_MS'),
    dailyPause: readDailyPause(env),
    minFreeBytes: readWhole(env, 'MIN_FREE_GB') * 1e9,
    diskPath: env.DISK_PATH,
  };
}

/** The bits a transaction gets and the bits it loses. */
export interface FlagEdit { set: bigint; clear: bigint }

/** Whether the row holds the text the backend writes, with each transaction once. */
export const isReadable = (stored: StoredTransaction[], text: string): boolean =>
  JSON.stringify(stored) === text && new Set(stored.map((tx) => tx.txid)).size === stored.length;

/** Changes the named bits of the named transactions and proves that nothing else in the text moved. */
export function editFlags(text: string, edits: ReadonlyMap<string, FlagEdit>): { text: string; changes: FlagChange[] } {
  const transactions = JSON.parse(text) as StoredTransaction[];
  const changes: FlagChange[] = [];
  for (const tx of transactions) {
    const edit = edits.get(tx.txid);
    if (tx.flags === undefined || !edit) { continue; }
    const before = tx.flags;
    const flags = (BigInt(before) | edit.set) & ~edit.clear;
    if (flags === BigInt(before)) { continue; }
    // A number stays one as long as it can hold the value.
    tx.flags = typeof before === 'number' && Number.isSafeInteger(before) ? Number(flags) : flags.toString();
    changes.push([tx.txid, before, tx.flags]);
  }
  const result = JSON.stringify(transactions);
  for (const [txid, before, after] of changes) {
    const edit = edits.get(txid);
    if (!edit || ((BigInt(before) ^ BigInt(after)) & ~(edit.set | edit.clear)) !== 0n) { throw new Error(`${txid} would change from ${before} to ${after}`); }
  }
  if (undoChanges(result, changes) !== text) { throw new Error('the stored text could not be restored to the character'); }
  return { text: result, changes };
}

/**
 * Goes through the stored blocks of a range from below and lets `visit` change
 * the flags of each. It waits during the daily pause, ends itself when the disk
 * runs full, and a dry run fails when a block of CONTROL turns out to be right.
 */
export abstract class MarkRun extends LockedRun {
  /** What a dry run expects in every block of CONTROL, for its error. */
  protected abstract readonly expected: string;

  constructor(
    protected readonly options: MarkOptions,
    protected readonly sources: MarkSources,
    stop: AbortSignal,
    protected readonly tables: FlagLogTable[],
    /** false: the run only reads and takes no lock. */
    private readonly changes = true,
  ) {
    super(options.write, stop, (line) => sources.log(line), changes);
  }

  /** What the run has counted so far. */
  protected abstract tally(): string;
  /** Does one block. Whether its summary held a flag that is wrong; null: a signal came before it was written. */
  protected abstract visit(height: number, hash: string): Promise<boolean | null>;
  /** The blocks the run goes through, out of the stored ones of the range. */
  protected choose(blocks: StoredBlock[]): StoredBlock[] { return blocks; }
  /** The only heights of the range the run looks at; null: all of them. */
  protected wanted(): ReadonlySet<number> | null { return null; }
  /** What else the first line of the log says about the run. */
  protected details(): string { return ''; }
  /** What makes the run fail once every block is done; null: nothing. */
  protected failure(): string | null { return null; }

  protected async runLocked(): Promise<'complete' | 'stopped'> {
    const { write, start, end, control, pauseMs, dailyPause, minFreeBytes, diskPath, flagLog } = this.options;
    const { log } = this.sources;
    if (write) { await this.logWriter().markCut(); }
    const { blocks, gaps } = await this.selectBlocks();
    log(`${write ? 'write' : this.changes ? 'dry run' : 'comparison'}, heights ${start} to ${end}, ${blocks.length} blocks, ${this.tables.join(' and ')}${this.details()}, pause ${pauseMs} ms and from ${dailyPause.from} to ${dailyPause.to}, at least ${minFreeBytes / 1e9} GB free on ${diskPath}`);

    const wrong = new Set<number>();
    let done = 0;
    let last = 'none';
    const progress = (): string => `${done} of ${blocks.length} blocks, the last one ${last}, ${this.tally()}${gaps}`;
    for (const { height, hash } of blocks) {
      for (let announced = false; !this.stop.aborted && isPaused(dailyPause, this.sources.now()); announced = true) {
        if (!announced) { log(`waiting for the end of the daily pause at ${dailyPause.to}, ${progress()}`); }
        await this.pause(5000);
      }
      if (this.stop.aborted) { log(`stopped, ${progress()}`); return 'stopped'; }
      for (const place of flagLog ? [diskPath, path.dirname(flagLog)] : [diskPath]) {
        const free = await this.sources.freeBytes(place);
        if (free < minFreeBytes) { throw new Error(`only ${(free / 1e9).toFixed(1)} GB free on ${place}, ${progress()}`); }
      }
      try {
        const found = await this.visit(height, hash);
        if (found === null) { log(`stopped, ${progress()}`); return 'stopped'; }
        if (found) { wrong.add(height); }
      } catch (e) {
        throw new Error(`block ${height} ${hash}: ${e instanceof Error ? e.message : e}. ${progress()}`);
      }
      last = `${height}`;
      if (++done % 1000 === 0) { log(progress()); }
      await this.pause(pauseMs);
    }
    const without = control.filter((height) => !wrong.has(height));
    if (without.length) { throw new Error(`${this.expected} found at ${without.join(' ')}, which CONTROL names, ${progress()}`); }
    const failure = this.failure();
    if (failure !== null) { throw new Error(`${failure}, ${progress()}`); }
    log(`complete, ${progress()}`);
    return 'complete';
  }

  private logWriter(): FlagLogWriter {
    if (!this.sources.flagLog) { throw new Error('no log to write the flags to'); }
    return this.sources.flagLog;
  }

  /**
   * The blocks of the best chain at the wanted heights of the range, from below. The backend stores
   * every block from the first inscription on, and an older one when a visitor
   * asks for it. A run that only reads goes on without the others and says how
   * many they are; a run that changes something ends.
   */
  private async selectBlocks(): Promise<{ blocks: StoredBlock[]; gaps: string }> {
    const { start, end } = this.options;
    const wanted = this.wanted();
    const isWanted = (height: number): boolean => wanted === null || wanted.has(height);
    const rows = (await this.query<RowDataPacket[]>('SELECT height, hash FROM blocks WHERE stale = 0 AND height BETWEEN ? AND ? ORDER BY height', [start, end])).filter((row) => isWanted(row.height));
    const found = new Set(rows.map((row) => row.height));
    const missing: number[] = [];
    for (let height = start; height <= end; height++) { if (isWanted(height) && !found.has(height)) { missing.push(height); } }
    if (missing.length && (this.changes || !rows.length)) { throw new Error(`no block is stored at ${missing.length} heights, the first is ${missing[0]}`); }
    return {
      blocks: this.choose(rows as unknown as StoredBlock[]),
      gaps: missing.length ? `, no block is stored at ${missing.length} heights between ${missing[0]} and ${missing[missing.length - 1]}` : '',
    };
  }

  /**
   * Writes one row and returns what changed in it. It is locked from the
   * read to the write, so nothing the backend stores in between is lost, and the
   * log has it on disk before it is committed. The version stays: the row holds
   * what the backend would compute.
   */
  protected async writeFlags(table: FlagLogTable, height: number, hash: string, edits: ReadonlyMap<string, FlagEdit>): Promise<FlagChange[]> {
    const column = FLAG_COLUMNS[table];
    return this.transaction(async (query) => {
      const [row] = await query<RowDataPacket[]>(`SELECT ${column} AS transactions, version FROM ${table} WHERE id = ? FOR UPDATE`, [hash]);
      if (!row) { return []; }
      const { text, changes } = editFlags(row.transactions, edits);
      if (!changes.length) { return changes; }
      await query(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [text, hash]);
      const [after] = await query<RowDataPacket[]>(`SELECT ${column} AS transactions, version FROM ${table} WHERE id = ?`, [hash]);
      if (after.transactions !== text || after.version !== row.version) { throw new Error('the row reads back differently'); }
      if (this.options.write) {
        await this.logWriter().append({
          ...(table === 'blocks_templates' ? { table } : {}),
          height, hash, from: row.version, to: row.version, before: sha256(row.transactions), after: sha256(text), changes,
        });
      }
      return changes;
    });
  }
}
