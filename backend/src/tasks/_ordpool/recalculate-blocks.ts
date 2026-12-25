/**
 * Computes stored blocks again with the parser this build contains: either
 * their statistics (ordpool_stats and its satellite tables) or the ordpool
 * flags of their transactions (blocks_summaries).
 *
 * MUTATES PRODUCTION DATA, and only when someone starts it: it is a program of
 * its own, not part of the backend service. No restart, no deploy and no
 * version number starts or continues a run.
 *
 * Run from the build root, with the config of the backend in
 * MEMPOOL_CONFIG_FILE:
 *
 *   MODE=dry-run KIND=statistics START=856500 END=857499 HEIGHTS_FILE=/path/heights.txt \
 *     PAUSE_MS=250 PAUSE_FROM=12:00 PAUSE_TO=12:30 MIN_FREE_GB=100 DISK_PATH=/ \
 *     node tasks/_ordpool/recalculate-blocks.js
 *
 *   MODE          dry-run computes, writes and compares inside a transaction and
 *                 rolls it back; write commits it
 *   KIND          statistics | flags, never both in one run; flags-undo takes back
 *                 what a run of flags wrote
 *   START, END    a range of heights, both ends included
 *   HEIGHTS_FILE  heights, one per line; a height that is also in the range is
 *                 computed once and counts as one of the list
 *   PAUSE_MS      pause after every block
 *   PAUSE_FROM, PAUSE_TO
 *                 a time of day, Berlin time, in which no block is started; it
 *                 may go past midnight
 *   MIN_FREE_GB   the run stops when DISK_PATH has less free space than this
 *   FLAG_LOG      required for flags with MODE=write, which appends every block it
 *                 changes, and for flags-undo, which reads it; refused elsewhere
 *
 * Only the blocks of the range and the list are touched. A block that already
 * has the target version is left out, so the same command continues a run that
 * was stopped. The daily rows of the statistics are built after the last block:
 * when a run ends early, its blocks are new and the days they lie on still old,
 * until the same command has run to its end.
 *
 * New blocks come first: before each block the run waits until the newest block
 * of the node is stored. It says every five minutes what it waits for and ends
 * itself after 30 minutes; the daily pause does not count.
 *
 * SIGTERM and SIGINT stop it after the block it is writing. It also stops, with
 * the current block rolled back, on everything it does not expect: see
 * recalculation.ts. Exit code: 0 complete, 1 stopped by itself, 2 wrong usage,
 * 3 stopped by a signal.
 */
import * as fs from 'fs';
import { getFirstInscriptionHeight } from 'ordpool-parser';

import bitcoinCore from '../../api/bitcoin/bitcoin-client';
import config from '../../config';
import DB from '../../database';
import { FlagLog, openFlagLog, Recalculation, RecalculationOptions } from './recalculation';

const USAGE = 'MODE=dry-run|write KIND=statistics|flags|flags-undo [FLAG_LOG=path] [START=n END=n] [HEIGHTS_FILE=path] PAUSE_MS=n PAUSE_FROM=hh:mm PAUSE_TO=hh:mm MIN_FREE_GB=n DISK_PATH=path node tasks/_ordpool/recalculate-blocks.js';

/** Every setting is required and none is defaulted, except that either the range or the list may be absent. */
export function readOptions(env: NodeJS.ProcessEnv, readFile: (path: string) => string, firstHeight: number): RecalculationOptions {
  const whole = (name: string, text: string | undefined): number => {
    if (!text || !/^\d+$/.test(text)) { throw new Error(`${name} is not a whole number: ${text}`); }
    return Number(text);
  };
  if (env.MODE !== 'dry-run' && env.MODE !== 'write') { throw new Error(`MODE is neither dry-run nor write: ${env.MODE}`); }
  if (env.KIND !== 'statistics' && env.KIND !== 'flags' && env.KIND !== 'flags-undo') { throw new Error(`KIND is neither statistics nor flags nor flags-undo: ${env.KIND}`); }
  const logs = env.KIND === 'flags-undo' || (env.KIND === 'flags' && env.MODE === 'write');
  if (logs && !env.FLAG_LOG) { throw new Error('FLAG_LOG is missing'); }
  if (!logs && env.FLAG_LOG !== undefined) { throw new Error(`KIND=${env.KIND} MODE=${env.MODE} keeps no log, FLAG_LOG has no meaning`); }
  const time = (name: string, text: string | undefined): string => {
    if (!text || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) { throw new Error(`${name} is not a time of day like 07:05: ${text}`); }
    return text;
  };
  const dailyPause = { from: time('PAUSE_FROM', env.PAUSE_FROM), to: time('PAUSE_TO', env.PAUSE_TO) };
  if (dailyPause.from === dailyPause.to) { throw new Error(`PAUSE_FROM and PAUSE_TO are both ${dailyPause.from}`); }
  if (!env.DISK_PATH) { throw new Error('DISK_PATH is missing'); }

  const listed = env.HEIGHTS_FILE === undefined ? []
    : readFile(env.HEIGHTS_FILE).split('\n').map((line) => line.trim()).filter((line) => line !== '').map((line) => whole('HEIGHTS_FILE', line));
  const range: number[] = [];
  if (env.START !== undefined || env.END !== undefined) {
    const start = whole('START', env.START);
    const end = whole('END', env.END);
    if (start > end) { throw new Error(`START ${start} is above END ${end}`); }
    for (let height = start; height <= end; height++) { range.push(height); }
  }
  const heights = [...new Set([...listed, ...range])].sort((a, b) => a - b);
  if (!heights.length) { throw new Error('Neither a range nor a list of heights'); }
  if (heights[0] < firstHeight) { throw new Error(`Height ${heights[0]} is below the first height with statistics, ${firstHeight}`); }

  return {
    kind: env.KIND,
    write: env.MODE === 'write',
    heights,
    listed: new Set(listed),
    pauseMs: whole('PAUSE_MS', env.PAUSE_MS),
    dailyPause,
    minFreeBytes: whole('MIN_FREE_GB', env.MIN_FREE_GB) * 1e9,
    diskPath: env.DISK_PATH,
    flagLog: env.FLAG_LOG ?? null,
  };
}

/* eslint-disable no-console */
async function main(): Promise<number> {
  let options: RecalculationOptions;
  let flagLog: FlagLog | null;
  try {
    options = readOptions(process.env, (path) => fs.readFileSync(path, 'utf8'), getFirstInscriptionHeight(config.MEMPOOL.NETWORK));
    flagLog = await openFlagLog(options);
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\nUsage: ${USAGE}`);
    return 2;
  }
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      console.log(`recalculation: ${signal}, stopping after the current block`);
      stop.abort();
    });
  }
  const recalculation = new Recalculation(options, {
    readBlock: (hash) => bitcoinCore.getBlock(hash, 2),
    newestBlock: async () => { const { bestblockhash, blocks } = await bitcoinCore.getBlockchainInfo(); return { hash: bestblockhash, height: blocks }; },
    freeBytes: async (path) => { const { bavail, bsize } = await fs.promises.statfs(path); return bavail * bsize; },
    now: () => new Date(),
    flagLog,
    log: (line) => console.log(`recalculation: ${line}`),
  }, stop.signal);
  try {
    return await recalculation.run() === 'complete' ? 0 : 3;
  } catch (e) {
    console.error(`recalculation: HALTED: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
}

if (require.main === module) {
  // The pool may hold a connection that no longer answers, so the process does not wait for it to close.
  main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
