/**
 * Takes the mark "non-standard" (bit 5 of the flags) off stored transactions
 * that carry it only because the esplora server gave an anchor output they
 * spend the type "unknown".
 *
 * MUTATES PRODUCTION DATA, and only when someone starts it: it is a program of
 * its own, not part of the backend service. No restart, no deploy and no
 * version number starts or continues a run.
 *
 * Run from the build root, with the config of the backend in
 * MEMPOOL_CONFIG_FILE:
 *
 *   MODE=dry-run TEMPLATES=yes START=863501 END=981000 CONTROL=971000,980800 \
 *     PAUSE_MS=50 PAUSE_FROM=03:20 PAUSE_TO=04:30 MIN_FREE_GB=100 DISK_PATH=/ \
 *     node tasks/_ordpool/recalculate-nonstandard.js
 *
 *   MODE          dry-run computes, writes and compares inside a transaction and
 *                 rolls it back; write commits it
 *   TEMPLATES     yes also works on the expected blocks (blocks_templates), no
 *                 leaves them alone
 *   START, END    a range of heights, both ends included. Up to 863500 spending an
 *                 anchor output was non-standard, so no mark there is wrong
 *   CONTROL       required for a dry run, refused for write: heights that are known
 *                 to hold a wrong mark. The run fails when it finds none in one
 *   PAUSE_MS      pause after every block and after every request to the node
 *   PAUSE_FROM, PAUSE_TO
 *                 a time of day, Berlin time, in which no block is started; it
 *                 may go past midnight
 *   MIN_FREE_GB   the run stops when DISK_PATH has less free space than this
 *   FLAG_LOG      required for write, which appends every row it changes; refused
 *                 for a dry run. recalculate-blocks.js with KIND=flags-undo takes
 *                 the run back with it, and only then an earlier KIND=flags run
 *
 * A row without a marked transaction is done once it is read. For the others
 * only the marked transactions are fetched. The mark goes where a transaction
 * spends an anchor output and the rule of the backend (Common.isNonStandard, at
 * the height of the block) calls it standard. It is never set, and a
 * transaction that is standard for another reason keeps it and is counted.
 *
 * The same command continues a run that was stopped: rows that are done hold no
 * wrong mark any more. SIGTERM and SIGINT stop it after the current row, any
 * error ends it with that row rolled back.
 * Exit code: 0 complete, 1 stopped by an error, 2 wrong usage, 3 stopped by a signal.
 */
// First, because esplora-api and common import each other: loaded from this end, Common is there when esplora-api reads it.
import { nodeSources } from './node-sources';

import { RowDataPacket } from 'mysql2/typings/mysql';

import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { Common } from '../../api/common';
import { ORDPOOL_PARSER_FLAG_GENERATION } from '../../api/ordpool-parser-flag-version';
import transactionUtils from '../../api/transaction-utils';
import { TransactionFlags } from '../../mempool.interfaces';
import { FlagChange, FlagLogTable, FlagLogWriter, FLAG_COLUMNS } from './flag-log';
import { startManually } from './manual-run';
import { editFlags, FlagEdit, isReadable, MarkOptions, MarkRun, MarkSources, readMarkOptions, StoredTransaction } from './mark-run';

const USAGE = 'MODE=dry-run|write TEMPLATES=yes|no START=n END=n [CONTROL=n,n] [FLAG_LOG=path] PAUSE_MS=n PAUSE_FROM=hh:mm PAUSE_TO=hh:mm MIN_FREE_GB=n DISK_PATH=path node tasks/_ordpool/recalculate-nonstandard.js';

const ANCHOR_SCRIPT = '51024e73';
/** Transactions fetched with one request. */
const FETCH_SIZE = 50;

export interface NonstandardOptions extends MarkOptions {
  templates: boolean;
}

export interface NonstandardSources extends MarkSources {
  /** The transactions the node knows of these; the others are missing in the answer. */
  readTransactions(txids: string[]): Promise<IEsploraApi.Transaction[]>;
}

/** Counted for each table on its own. */
export interface NonstandardCounts {
  /** Rows that lost a mark (in a dry run: would lose one). */
  changedRows: number;
  /** Rows without a wrong mark. */
  unchangedRows: number;
  /** Blocks without a row in the table. */
  withoutRow: number;
  /** Summaries below the generation of the backend, which computes them itself. */
  leftToBackend: number;
  /** Rows whose text is not what the backend writes. */
  unreadable: number;
  /** Transactions that lost the mark. */
  cleared: number;
  /** Marked transactions that are non-standard. */
  nonstandard: number;
  /** Marked transactions that are standard, but not because of an anchor output. They keep the mark. */
  otherCause: number;
  /** Marked transactions the node does not know, or knows without one of the outputs they spend. They keep the mark. */
  unknown: number;
}

type Verdict = 'cleared' | 'nonstandard' | 'otherCause' | 'unknown';

/** Every setting is required and none is defaulted. */
export function readNonstandardOptions(env: NodeJS.ProcessEnv): NonstandardOptions {
  const options = readMarkOptions(env);
  if (env.TEMPLATES !== 'yes' && env.TEMPLATES !== 'no') { throw new Error(`TEMPLATES is neither yes nor no: ${env.TEMPLATES}`); }
  return { ...options, templates: env.TEMPLATES === 'yes' };
}

const isMarked = ({ flags }: StoredTransaction): boolean => (BigInt(flags ?? 0) & TransactionFlags.nonstandard) !== 0n;

/** What a marked transaction is by the rule of the backend. */
export function judge(tx: IEsploraApi.Transaction | undefined, height: number): Verdict {
  if (!tx || tx.vin.some((vin) => !vin.is_coinbase && !vin.prevout)) { return 'unknown'; }
  if (Common.isNonStandard(transactionUtils.extendMempoolTransaction(tx), height)) { return 'nonstandard'; }
  return tx.vin.some((vin) => vin.prevout?.scriptpubkey === ANCHOR_SCRIPT) ? 'cleared' : 'otherCause';
}

/** Takes the mark off the named transactions and proves that nothing else in the text moved. */
export const withoutMarks = (text: string, txids: ReadonlySet<string>): { text: string; changes: FlagChange[] } => editFlags(text, withoutMark(txids));

const withoutMark = (txids: ReadonlySet<string>): Map<string, FlagEdit> => new Map([...txids].map((txid) => [txid, { set: 0n, clear: TransactionFlags.nonstandard }]));

export class NonstandardRun extends MarkRun {
  readonly counts: Partial<Record<FlagLogTable, NonstandardCounts>> = {};
  protected readonly expected = 'no wrong mark';

  constructor(options: NonstandardOptions, protected readonly sources: NonstandardSources, stop: AbortSignal) {
    super(options, sources, stop, options.templates ? ['blocks_summaries', 'blocks_templates'] : ['blocks_summaries']);
    for (const table of this.tables) {
      this.counts[table] = { changedRows: 0, unchangedRows: 0, withoutRow: 0, leftToBackend: 0, unreadable: 0, cleared: 0, nonstandard: 0, otherCause: 0, unknown: 0 };
    }
  }

  protected tally(): string { return JSON.stringify(this.counts); }

  protected async visit(height: number, hash: string): Promise<boolean | null> {
    const verdicts = new Map<string, Verdict>();
    let wrong = false;
    for (const table of this.tables) {
      const cleared = await this.recalculate(table, height, hash, verdicts);
      if (cleared === null) { return null; }
      if (cleared && table === 'blocks_summaries') { wrong = true; }
    }
    return wrong;
  }

  /** One row of one table: how many marks went. Null: a signal came before the row was written. */
  private async recalculate(table: FlagLogTable, height: number, hash: string, verdicts: Map<string, Verdict>): Promise<number | null> {
    const counts = this.counts[table] as NonstandardCounts;
    const column = FLAG_COLUMNS[table];
    const name = `block ${height} ${hash}${table === 'blocks_templates' ? ' template' : ''}`;
    const [row] = await this.query<RowDataPacket[]>(`SELECT ${column} AS transactions, version FROM ${table} WHERE id = ?`, [hash]);
    if (!row) { counts.withoutRow++; return 0; }
    if (table === 'blocks_summaries' && row.version < ORDPOOL_PARSER_FLAG_GENERATION) { counts.leftToBackend++; return 0; }
    const stored = JSON.parse(row.transactions ?? '[]') as StoredTransaction[];
    const marked = stored.filter(isMarked).map((tx) => tx.txid);
    if (!marked.length) { counts.unchangedRows++; return 0; }
    if (!isReadable(stored, row.transactions)) {
      counts.unreadable++;
      this.sources.log(`${name}: the row does not hold the text the backend writes, left as it is`);
      return 0;
    }

    if (!await this.judgeAll(marked, height, verdicts)) { return null; }
    const wrong = new Set(marked.filter((txid) => verdicts.get(txid) === 'cleared'));
    const cleared = wrong.size ? (await this.writeFlags(table, height, hash, withoutMark(wrong))).length : 0;
    const kept = { nonstandard: 0, otherCause: 0, unknown: 0 };
    for (const txid of marked) {
      const verdict = verdicts.get(txid);
      if (verdict && verdict !== 'cleared') { kept[verdict]++; }
    }
    counts.cleared += cleared;
    counts.nonstandard += kept.nonstandard;
    counts.otherCause += kept.otherCause;
    counts.unknown += kept.unknown;
    counts[cleared ? 'changedRows' : 'unchangedRows']++;
    if (cleared || kept.otherCause || kept.unknown) {
      this.sources.log(`${name}: ${marked.length} of ${stored.length} marked, ${cleared} cleared, ${kept.nonstandard} non-standard, ${kept.otherCause} standard for another reason, ${kept.unknown} unknown to the node`);
    }
    return cleared;
  }

  /** Fetches the transactions that have no verdict yet. False: a signal came first. */
  private async judgeAll(txids: string[], height: number, verdicts: Map<string, Verdict>): Promise<boolean> {
    const open = txids.filter((txid) => !verdicts.has(txid));
    for (let i = 0; i < open.length; i += FETCH_SIZE) {
      if (this.stop.aborted) { return false; }
      const asked = open.slice(i, i + FETCH_SIZE);
      const answered = new Map((await this.sources.readTransactions(asked)).map((tx) => [tx.txid, tx]));
      for (const txid of asked) { verdicts.set(txid, judge(answered.get(txid), height)); }
      await this.pause(this.options.pauseMs);
    }
    return !this.stop.aborted;
  }
}

if (require.main === module) {
  startManually({
    name: 'non-standard',
    usage: USAGE,
    prepare: async () => {
      const options = readNonstandardOptions(process.env);
      return { options, flagLog: options.flagLog === null ? null : await FlagLogWriter.open(options.flagLog) };
    },
    run: ({ options, flagLog }, stop, log) => new NonstandardRun(options, { ...nodeSources(), flagLog, log }, stop).run(),
  });
}
