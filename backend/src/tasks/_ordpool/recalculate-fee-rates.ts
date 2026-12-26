/**
 * Gives the median and the average fee rate of stored blocks their decimals.
 * A row written as whole numbers says 0 for a block that pays 0.2 sat/vB.
 *
 * MUTATES PRODUCTION DATA, and only when someone starts it: it is a program of
 * its own, not part of the backend service. No restart, no deploy and no
 * version number starts or continues a run.
 *
 * Run from the build root, with the config of the backend in
 * MEMPOOL_CONFIG_FILE, and keep the output: it names both old values of every
 * row it changes, which is the way back.
 *
 *   MODE=dry-run START=970000 END=981000 PAUSE_MS=50 PAUSE_FROM=03:20 PAUSE_TO=04:30 \
 *     node tasks/_ordpool/recalculate-fee-rates.js
 *
 *   MODE          dry-run computes and reports, write also stores
 *   START, END    a range of heights, both ends included, worked from the top
 *   PAUSE_MS      pause after every block
 *   PAUSE_FROM, PAUSE_TO
 *                 a time of day, Berlin time, in which no block is started; it
 *                 may go past midnight
 *
 * All block data comes from the database, no block is read from a node. The median comes from
 * the stored summary of the block, through the function the backend uses for a
 * new block, the average from the fees and the weight in the row itself. Only
 * median_fee and avg_fee_rate are written.
 *
 * A stored median is replaced only by the value it was rounded from, at most
 * 0.5 sat/vB away. A larger distance has another cause (the median of a block
 * indexed from the node's own statistics leaves unused space out), and the
 * stored value stays. The average has one definition and is always computed.
 *
 * Both columns are written in one statement, so a row whose average has decimals
 * is done and the same command continues a run that was stopped. SIGTERM and
 * SIGINT stop it after the current block, any error ends it.
 * Exit code: 0 complete, 1 stopped by an error, 2 wrong usage, 3 stopped by a signal.
 */
import { averageFeeRate } from '../../api/_ordpool/average-fee-rate';
import { Common } from '../../api/common';
import DB from '../../database';
import { TransactionStripped } from '../../mempool.interfaces';
import { DailyPause, isPaused, startManually } from './manual-run';

const USAGE = 'MODE=dry-run|write START=n END=n PAUSE_MS=n PAUSE_FROM=hh:mm PAUSE_TO=hh:mm node tasks/_ordpool/recalculate-fee-rates.js';

export interface FeeRateOptions { write: boolean; start: number; end: number; pauseMs: number; dailyPause: DailyPause }
export interface FeeRateSources { now: () => Date; pause: (ms: number) => Promise<void>; log: (line: string) => void }
export interface FeeRateCounts {
  /** Rows whose rates got decimals (in a dry run: would get them). */
  restored: number;
  /** Rows whose stored whole numbers are already the exact rates. */
  unchanged: number;
  /** Rows whose median has another cause than rounding and stays, whatever their average does. */
  medianKept: number;
  /** Rows without a summary of all their transactions. */
  withoutSummary: number;
  /** Rows the backend wrote between reading and writing. */
  changedMeanwhile: number;
}

interface FeeRateRow { fees: number; weight: number; tx_count: number; median_fee: number; avg_fee_rate: number; transactions: string | null }

/** Every setting is required and none is defaulted. */
export function readFeeRateOptions(env: NodeJS.ProcessEnv): FeeRateOptions {
  const whole = (name: string): number => {
    const text = env[name];
    if (!text || !/^\d+$/.test(text)) { throw new Error(`${name} is not a whole number: ${text}`); }
    return Number(text);
  };
  const time = (name: string): string => {
    const text = env[name];
    if (!text || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) { throw new Error(`${name} is not a time of day like 07:05: ${text}`); }
    return text;
  };
  if (env.MODE !== 'dry-run' && env.MODE !== 'write') { throw new Error(`MODE is neither dry-run nor write: ${env.MODE}`); }
  const options = {
    write: env.MODE === 'write', start: whole('START'), end: whole('END'), pauseMs: whole('PAUSE_MS'),
    dailyPause: { from: time('PAUSE_FROM'), to: time('PAUSE_TO') },
  };
  if (options.start > options.end) { throw new Error(`START ${options.start} is above END ${options.end}`); }
  if (options.dailyPause.from === options.dailyPause.to) { throw new Error(`PAUSE_FROM and PAUSE_TO are both ${options.dailyPause.from}`); }
  return options;
}

/** Whether `stored` is `exact` rounded to a whole number. */
export function isRounded(stored: number, exact: number): boolean {
  return Number.isInteger(stored) && Math.abs(exact - stored) <= 0.5;
}

export async function recalculateFeeRates(options: FeeRateOptions, sources: FeeRateSources, stop: AbortSignal): Promise<{ result: 'complete' | 'stopped'; counts: FeeRateCounts }> {
  const counts: FeeRateCounts = { restored: 0, unchanged: 0, medianKept: 0, withoutSummary: 0, changedMeanwhile: 0 };
  const [open] = await DB.query(
    'SELECT height, hash FROM blocks WHERE height BETWEEN ? AND ? AND avg_fee_rate = FLOOR(avg_fee_rate) ORDER BY height DESC, hash', [options.start, options.end]);
  const blocks = open as { height: number; hash: string }[];
  sources.log(`${options.write ? 'write' : 'dry-run'}, heights ${options.start} to ${options.end}, ${blocks.length} blocks to do`);

  let done = 0;
  const progress = (): string => `${done} of ${blocks.length} blocks, ${JSON.stringify(counts)}`;
  for (const { height, hash } of blocks) {
    for (let announced = false; !stop.aborted && isPaused(options.dailyPause, sources.now()); announced = true) {
      if (!announced) { sources.log(`waiting for the end of the daily pause at ${options.dailyPause.to}, ${progress()}`); }
      await sources.pause(5000);
    }
    if (stop.aborted) {
      sources.log(`stopped, ${progress()}`);
      return { result: 'stopped', counts };
    }
    counts[await recalculateBlock(height, hash)]++;
    if (++done % 1000 === 0) { sources.log(progress()); }
    await sources.pause(options.pauseMs);
  }
  sources.log(`complete, ${progress()}`);
  return { result: 'complete', counts };

  async function recalculateBlock(height: number, hash: string): Promise<keyof FeeRateCounts> {
    const [rows] = await DB.query(
      `SELECT blocks.fees, blocks.weight, blocks.tx_count, blocks.median_fee, blocks.avg_fee_rate, blocks_summaries.transactions
        FROM blocks LEFT JOIN blocks_summaries ON blocks_summaries.id = blocks.hash WHERE blocks.hash = ?`, [hash]);
    const row = (rows as FeeRateRow[])[0];
    if (!row) { return 'changedMeanwhile'; }
    const summary: TransactionStripped[] = row.transactions ? JSON.parse(row.transactions) : [];
    if (summary.length !== row.tx_count) {
      sources.log(`block ${height} ${hash}: ${summary.length} of ${row.tx_count} transactions in the summary, left as it is`);
      return 'withoutSummary';
    }
    const { medianFee } = Common.calcEffectiveFeeStatistics(summary.map((tx) => ({
      txid: tx.txid, weight: tx.vsize * 4, fee: tx.fee, effectiveFeePerVsize: tx.rate, acceleration: tx.acc,
    })));
    const median = isRounded(row.median_fee, medianFee) ? medianFee : row.median_fee;
    const average = averageFeeRate(row.fees, row.weight);
    const kept = median !== medianFee;
    if (kept) { counts.medianKept++; }
    if (median === row.median_fee && average === row.avg_fee_rate) { return 'unchanged'; }
    if (options.write) {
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
    run: async (options, stop, log) => (await recalculateFeeRates(options, {
      now: () => new Date(), pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log,
    }, stop)).result,
  });
}
