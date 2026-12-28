/**
 * Compares and corrects the median and the average fee rate of stored blocks.
 *
 * MUTATES PRODUCTION DATA in MODE=write, and only when someone starts it: it is
 * a program of its own, not part of the backend service. No restart, no deploy
 * and no version number starts or continues a run.
 *
 * Run from the build root, with the config of the backend in
 * MEMPOOL_CONFIG_FILE, and keep the output: it names the old value of every
 * rate it changes, which is the way back.
 *
 *   MODE=compare START=0 END=981000 PAUSE_MS=0 PAUSE_FROM=03:20 PAUSE_TO=04:30 \
 *     node tasks/_ordpool/recalculate-fee-rates.js
 *   MODE=dry-run RATES=average START=0 END=981000 PAUSE_MS=0 PAUSE_FROM=03:20 PAUSE_TO=04:30 \
 *     node tasks/_ordpool/recalculate-fee-rates.js
 *
 *   MODE          compare holds every stored average against the node and writes
 *                 nothing, dry-run computes and reports, write also stores
 *   RATES         for dry-run and write. average: the average of every block of
 *                 the range, no other column is written. median-and-average:
 *                 both rates of the blocks whose average is a whole number
 *   START, END    a range of heights, both ends included, worked from the top
 *   PAUSE_MS      pause after every block
 *   PAUSE_FROM, PAUSE_TO
 *                 a time of day, Berlin time, in which no block is started; it
 *                 may go past midnight
 *
 * The average is what Bitcoin Core calls `avgfeerate`, with its decimals: the
 * fees over the weight of all transactions but the coinbase. That weight is in
 * no column of the database, so each block is one `getblockstats` call to
 * bitcoind, limited to the three numbers needed here. A block whose fees differ
 * between the node and the row stays as it is, is named and counted.
 *
 * compare counts three kinds: `exact` is the computed average, `inRange` another
 * value whose whole part is the `avgfeerate` of the node, `outOfRange` is
 * anything else, and those blocks are named.
 *
 * The median comes from the stored summary of the block and is the one the
 * backend gives a new block. A stored median is replaced only by the value it
 * was rounded from, at most 0.5 sat/vB away. A larger distance has another cause
 * (the median of a block indexed from the node's own statistics leaves unused
 * space out), and the stored value stays.
 *
 * Stale blocks are left out: the backend computes their statistics itself, and
 * a node need not have what `getblockstats` reads for them.
 *
 * A stopped run is continued by the same command. With RATES=average a corrected
 * block counts as unchanged; to skip those, set END to the last height named.
 * SIGTERM and SIGINT stop it after the current block, any error ends it.
 * Exit code: 0 complete, 1 stopped by an error, 2 wrong usage, 3 stopped by a signal.
 */
import { averageFeeRate } from '../../api/_ordpool/average-fee-rate';
import { medianFeeRate } from '../../api/_ordpool/median-fee-rate';
import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import { IBitcoinApi } from '../../api/bitcoin/bitcoin-api.interface';
import DB from '../../database';
import { TransactionStripped } from '../../mempool.interfaces';
import { DailyPause, isPaused, readDailyPause, readWhole, startManually } from './manual-run';

const USAGE = 'MODE=compare|dry-run|write [RATES=average|median-and-average] START=n END=n PAUSE_MS=n PAUSE_FROM=hh:mm PAUSE_TO=hh:mm node tasks/_ordpool/recalculate-fee-rates.js';

const STATS = ['avgfeerate', 'total_weight', 'totalfee'] as const;
export type NodeFeeStats = Pick<IBitcoinApi.BlockStats, typeof STATS[number]>;

export interface FeeRateOptions {
  mode: 'compare' | 'dry-run' | 'write';
  /** null in a comparison, which is about the average alone. */
  rates: 'average' | 'median-and-average' | null;
  start: number;
  end: number;
  pauseMs: number;
  dailyPause: DailyPause;
}
export interface FeeRateSources {
  /** What the node says about a block of the best chain. */
  readStats: (hash: string) => Promise<NodeFeeStats>;
  now: () => Date;
  pause: (ms: number) => Promise<void>;
  log: (line: string) => void;
}
export interface FeeRateCounts {
  /** Rows that got a more exact rate (in a dry run: would get one). */
  restored: number;
  /** Rows whose stored rates are already the exact ones. */
  unchanged: number;
  /** Rows whose median has another cause than rounding and stays, whatever their average does. */
  medianKept: number;
  /** Rows without a summary of all their transactions. */
  withoutSummary: number;
  /** Rows the backend wrote between reading and writing. */
  changedMeanwhile: number;
  /** Rows whose fees are not the ones the node counts. */
  feesDiffer: number;
}
export type ComparedCounts = Record<'exact' | 'inRange' | 'outOfRange' | 'feesDiffer' | 'changedMeanwhile', number>;

interface FeeRateRow { fees: number; tx_count: number; median_fee: number; avg_fee_rate: number; transactions: string | null }

/** Every setting is required and none is defaulted; only a comparison has no RATES. */
export function readFeeRateOptions(env: NodeJS.ProcessEnv): FeeRateOptions {
  const { MODE: mode, RATES: rates } = env;
  if (mode !== 'compare' && mode !== 'dry-run' && mode !== 'write') { throw new Error(`MODE is neither compare nor dry-run nor write: ${mode}`); }
  if (mode === 'compare' ? rates !== undefined : rates !== 'average' && rates !== 'median-and-average') {
    throw new Error(mode === 'compare' ? `RATES is for dry-run and write: ${rates}` : `RATES is neither average nor median-and-average: ${rates}`);
  }
  const options: FeeRateOptions = {
    mode, rates: (rates ?? null) as FeeRateOptions['rates'], start: readWhole(env, 'START'), end: readWhole(env, 'END'), pauseMs: readWhole(env, 'PAUSE_MS'),
    dailyPause: readDailyPause(env),
  };
  if (options.start > options.end) { throw new Error(`START ${options.start} is above END ${options.end}`); }
  return options;
}

/** Whether `stored` is `exact` rounded to a whole number. */
export function isRounded(stored: number, exact: number): boolean {
  return Number.isInteger(stored) && Math.abs(exact - stored) <= 0.5;
}

type Ended<C> = { result: 'complete' | 'stopped'; counts: C };

/** Works through the blocks of the range from the top; `work` counts what it did with one. */
async function eachBlock<C>(
  options: FeeRateOptions, sources: FeeRateSources, stop: AbortSignal, counts: C, work: (height: number, hash: string) => Promise<void>,
): Promise<Ended<C>> {
  const [open] = await DB.query(
    `SELECT height, hash FROM blocks WHERE height BETWEEN ? AND ? AND stale = 0
      ${options.rates === 'median-and-average' ? 'AND avg_fee_rate = FLOOR(avg_fee_rate)' : ''} ORDER BY height DESC, hash`, [options.start, options.end]);
  const blocks = open as { height: number; hash: string }[];
  sources.log(`${options.mode}${options.rates ? ` ${options.rates}` : ''}, heights ${options.start} to ${options.end}, ${blocks.length} blocks to do`);

  let done = 0;
  const progress = (): string => `${done} of ${blocks.length} blocks${done ? `, down to height ${blocks[done - 1].height}` : ''}, ${JSON.stringify(counts)}`;
  for (const { height, hash } of blocks) {
    for (let announced = false; !stop.aborted && isPaused(options.dailyPause, sources.now()); announced = true) {
      if (!announced) { sources.log(`waiting for the end of the daily pause at ${options.dailyPause.to}, ${progress()}`); }
      await sources.pause(5000);
    }
    if (stop.aborted) {
      sources.log(`stopped, ${progress()}`);
      return { result: 'stopped', counts };
    }
    await work(height, hash);
    if (++done % 1000 === 0) { sources.log(progress()); }
    await sources.pause(options.pauseMs);
  }
  sources.log(`complete, ${progress()}`);
  return { result: 'complete', counts };
}

/** The exact average of a block, or null where the node counts other fees than the row holds. */
async function readAverage(height: number, hash: string, fees: number, sources: FeeRateSources): Promise<{ average: number; whole: number } | null> {
  const stats = await sources.readStats(hash);
  if (stats.totalfee !== fees) {
    sources.log(`block ${height} ${hash}: fees ${fees} in the row, ${stats.totalfee} at the node, left as it is`);
    return null;
  }
  return { average: averageFeeRate(stats.totalfee, stats.total_weight), whole: stats.avgfeerate };
}

/** A stored average beside the exact one, or why there is nothing to hold it against. */
async function readStoredAverage(height: number, hash: string, sources: FeeRateSources): Promise<{ fees: number; stored: number; average: number; whole: number } | 'changedMeanwhile' | 'feesDiffer'> {
  const [rows] = await DB.query('SELECT fees, avg_fee_rate FROM blocks WHERE hash = ?', [hash]);
  const row = (rows as FeeRateRow[])[0];
  if (!row) { return 'changedMeanwhile'; }
  const node = await readAverage(height, hash, row.fees, sources);
  return node ? { fees: row.fees, stored: row.avg_fee_rate, ...node } : 'feesDiffer';
}

/** Holds every stored average of the range against the node. Writes nothing. */
export function compareFeeRates(options: FeeRateOptions, sources: FeeRateSources, stop: AbortSignal): Promise<Ended<ComparedCounts>> {
  const counts: ComparedCounts = { exact: 0, inRange: 0, outOfRange: 0, feesDiffer: 0, changedMeanwhile: 0 };
  return eachBlock(options, sources, stop, counts, async (height, hash) => { counts[await compareBlock(height, hash)]++; });

  async function compareBlock(height: number, hash: string): Promise<keyof ComparedCounts> {
    const block = await readStoredAverage(height, hash, sources);
    if (typeof block === 'string') { return block; }
    const { stored, average, whole } = block;
    // The whole part decides first: an average the node does not confirm is never exact.
    if (Math.floor(stored) === whole) { return stored === average ? 'exact' : 'inRange'; }
    sources.log(`block ${height} ${hash}: average ${stored} is out of range, avgfeerate ${whole}, computed ${average}`);
    return 'outOfRange';
  }
}

/** Corrects the rates RATES names; a dry run only reports them. */
export function recalculateFeeRates(options: FeeRateOptions, sources: FeeRateSources, stop: AbortSignal): Promise<Ended<FeeRateCounts>> {
  const counts: FeeRateCounts = { restored: 0, unchanged: 0, medianKept: 0, withoutSummary: 0, changedMeanwhile: 0, feesDiffer: 0 };
  const recalculate = options.rates === 'average' ? recalculateAverage : recalculateBoth;
  return eachBlock(options, sources, stop, counts, async (height, hash) => { counts[await recalculate(height, hash)]++; });

  async function recalculateAverage(height: number, hash: string): Promise<keyof FeeRateCounts> {
    const block = await readStoredAverage(height, hash, sources);
    if (typeof block === 'string') { return block; }
    const { fees, stored, average } = block;
    if (average === stored) { return 'unchanged'; }
    if (options.mode === 'write') {
      const [result] = await DB.query(
        'UPDATE blocks SET avg_fee_rate = ? WHERE hash = ? AND fees = ? AND avg_fee_rate = ?', [average, hash, fees, stored]);
      if ((result as { affectedRows: number }).affectedRows !== 1) { return 'changedMeanwhile'; }
    }
    sources.log(`block ${height} ${hash}: average ${stored} -> ${average}`);
    return 'restored';
  }

  async function recalculateBoth(height: number, hash: string): Promise<keyof FeeRateCounts> {
    const [rows] = await DB.query(
      `SELECT blocks.fees, blocks.tx_count, blocks.median_fee, blocks.avg_fee_rate, blocks_summaries.transactions
        FROM blocks LEFT JOIN blocks_summaries ON blocks_summaries.id = blocks.hash WHERE blocks.hash = ?`, [hash]);
    const row = (rows as FeeRateRow[])[0];
    if (!row) { return 'changedMeanwhile'; }
    const summary: TransactionStripped[] = row.transactions ? JSON.parse(row.transactions) : [];
    if (summary.length !== row.tx_count) {
      sources.log(`block ${height} ${hash}: ${summary.length} of ${row.tx_count} transactions in the summary, left as it is`);
      return 'withoutSummary';
    }
    const node = await readAverage(height, hash, row.fees, sources);
    if (!node) { return 'feesDiffer'; }
    const medianFee = medianFeeRate(summary);
    const median = isRounded(row.median_fee, medianFee) ? medianFee : row.median_fee;
    const average = node.average;
    const kept = median !== medianFee;
    if (kept) { counts.medianKept++; }
    if (median === row.median_fee && average === row.avg_fee_rate) { return 'unchanged'; }
    if (options.mode === 'write') {
      const [result] = await DB.query(
        'UPDATE blocks SET median_fee = ?, avg_fee_rate = ? WHERE hash = ? AND median_fee = ? AND avg_fee_rate = ?',
        [median, average, hash, row.median_fee, row.avg_fee_rate]);
      if ((result as { affectedRows: number }).affectedRows !== 1) { return 'changedMeanwhile'; }
    }
    sources.log(`block ${height} ${hash}: median ${row.median_fee} -> ${median}, average ${row.avg_fee_rate} -> ${average}${kept ? `, computed median ${medianFee} not taken` : ''}`);
    return 'restored';
  }
}

if (require.main === module) {
  startManually({
    name: 'fee rates',
    usage: USAGE,
    prepare: () => readFeeRateOptions(process.env),
    run: async (options, stop, log) => (await (options.mode === 'compare' ? compareFeeRates : recalculateFeeRates)(options, {
      readStats: (hash) => bitcoinClient.getBlockStats(hash, STATS),
      now: () => new Date(), pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log,
    }, stop)).result,
  });
}
