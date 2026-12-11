import { createHash } from 'crypto';
import { monitorEventLoopDelay, PerformanceObserver, performance } from 'perf_hooks';
import logger from '../../../logger';
import ordpoolStatisticsApi, { StatisticsPlan } from './ordpool-statistics.api';
import { AGGREGATIONS, Aggregation, ChartType, Interval, INTERVALS } from './ordpool-statistics-interface';

// HACK -- Ordpool: the statistics route answers from memory, never from
// MariaDB. Every chart (type x interval x aggregation) is computed ahead with
// the same SQL the route used to run per request, and kept as its finished
// JSON body:
//
// - `rollup` charts (day and coarser, and long block/hour windows coarsened to
//   day) after every successful daily-rollup refresh (every 3 min);
// - `live` charts (block up to 2 days, hour up to 14 days) on every new block
//   and every minute, because their window ends at NOW() and the newest
//   block's stats arrive after the block itself.
//
// A refresh that fails keeps the last body with the time of its state. Runs of
// one kind never overlap: a tick that finds the previous run still going is
// skipped, not queued.
//
// A run shares the event loop with every request: it hands the loop back
// (setImmediate) before each query and after every PLAN_BATCH plans, so one
// synchronous stretch holds at most one body (JSON and sha256) and
// PLAN_BATCH plans. The journal line names each kind's longest stretch and
// largest body; a second line names the loop delay and the GC pauses.

export type RefreshKind = 'rollup' | 'live';

export interface StatisticsSnapshot {
  /** The JSON body, exactly what `res.json(rows)` sent. */
  body: string;
  /** Strong ETag over the body. */
  etag: string;
  /** When the rows were read (ms). */
  asOf: number;
}

/** Minimal surface of the collaborators, for tests. Everything that touches
 *  MariaDB goes through ordpool-statistics.api.ts. */
export interface SnapshotDeps {
  chartTypes(): readonly ChartType[];
  plan(type: ChartType, interval: Interval, aggregation: Aggregation): StatisticsPlan;
  isReady(table: string): Promise<boolean>;
  query(sql: string): Promise<unknown[]>;
  now(): number;
  /** Hands the event loop to waiting I/O and timers, then resumes. */
  yieldToLoop(): Promise<void>;
  /** A monotonic clock in ms, for the length of synchronous stretches. */
  syncClock(): number;
}

const defaultDeps: SnapshotDeps = {
  chartTypes: () => ordpoolStatisticsApi.chartTypes(),
  plan: (t, i, a) => ordpoolStatisticsApi.planOrdpoolStatistics(t, i, a),
  isReady: (table) => ordpoolStatisticsApi.isRollupReady(table),
  query: (sql) => ordpoolStatisticsApi.runQuery(sql),
  now: () => Date.now(),
  yieldToLoop: () => new Promise<void>((resolve) => setImmediate(resolve)),
  syncClock: () => performance.now(),
};

/** Plans computed between two hand-backs of the event loop. */
export const PLAN_BATCH = 50;

interface RunStats { runs: number; skipped: number; failedQueries: number; durationsMs: number[]; longestSyncMs: number; largestBodyBytes: number }

export class OrdpoolStatisticsSnapshots {
  private readonly store = new Map<string, StatisticsSnapshot>();
  private readonly running = new Set<RefreshKind>();
  private stats: Record<RefreshKind, RunStats> = { rollup: emptyRunStats(), live: emptyRunStats() };

  constructor(private readonly deps: SnapshotDeps = defaultDeps) {}

  /** Live charts are recomputed this often, besides on every new block. */
  static readonly LIVE_INTERVAL_MS = 60 * 1000;
  /** The journal line comes this often. */
  static readonly STATS_LOG_INTERVAL_MS = 5 * 60 * 1000;

  /**
   * Warm both kinds once, then refresh live charts every minute and log the
   * run statistics every 5 minutes. The rollup refresher and new blocks call
   * `refresh` themselves (wired in index.ts). The timers do not keep the
   * process alive.
   */
  start(): void {
    this.refreshLogged('rollup').then(() => this.refreshLogged('live'));
    setInterval(() => { this.refreshLogged('live'); }, OrdpoolStatisticsSnapshots.LIVE_INTERVAL_MS).unref?.();
    setInterval(() => logger.info(this.statsLine(), 'Ordpool'), OrdpoolStatisticsSnapshots.STATS_LOG_INTERVAL_MS).unref?.();
    startEventLoopLog(OrdpoolStatisticsSnapshots.STATS_LOG_INTERVAL_MS);
  }

  /** `refresh` for a timer or event: an unexpected failure goes to the log. */
  refreshLogged(kind: RefreshKind): Promise<void> {
    return this.refresh(kind).then(
      () => undefined,
      (e) => logger.err(`ordpool statistics ${kind} refresh failed: ${e instanceof Error ? e.message : e}`, 'Ordpool'),
    );
  }

  static key(type: string, interval: string, aggregation: string): string {
    return `${type}|${interval}|${aggregation}`;
  }

  get(type: ChartType, interval: Interval, aggregation: Aggregation): StatisticsSnapshot | undefined {
    return this.store.get(OrdpoolStatisticsSnapshots.key(type, interval, aggregation));
  }

  /**
   * Compute every chart of `kind` again. Each distinct SQL runs once per run
   * (several URLs share one query after coarsening). A rollup chart whose
   * table is not ready keeps its last body; a failing query too.
   * Returns false when a run of the same kind was still going (skipped).
   */
  async refresh(kind: RefreshKind): Promise<boolean> {
    if (this.running.has(kind)) {
      this.stats[kind].skipped++;
      return false;
    }
    this.running.add(kind);
    const started = this.deps.now();
    let resumed = this.deps.syncClock();
    let plans = 0;
    // Ends the current synchronous stretch: records its length, hands the loop back.
    const pause = async (): Promise<void> => {
      this.stats[kind].longestSyncMs = Math.max(this.stats[kind].longestSyncMs, this.deps.syncClock() - resumed);
      await this.deps.yieldToLoop();
      resumed = this.deps.syncClock();
    };
    try {
      const bodies = new Map<string, StatisticsSnapshot | null>();
      const ready = new Map<string, boolean>();
      for (const type of this.deps.chartTypes()) {
        for (const interval of INTERVALS) {
          for (const aggregation of AGGREGATIONS) {
            if (plans > 0 && plans % PLAN_BATCH === 0) { await pause(); }
            plans++;
            const plan = this.deps.plan(type, interval, aggregation);
            if (plan.kind !== kind) { continue; }
            if (plan.kind === 'rollup') {
              if (!ready.has(plan.table)) { ready.set(plan.table, await this.deps.isReady(plan.table)); }
              if (!ready.get(plan.table)) { continue; }
            }
            if (!bodies.has(plan.sql)) {
              await pause();
              bodies.set(plan.sql, await this.compute(kind, plan.sql));
            }
            const snapshot = bodies.get(plan.sql);
            if (snapshot) {
              this.store.set(OrdpoolStatisticsSnapshots.key(type, interval, aggregation), snapshot);
            }
          }
        }
      }
      return true;
    } finally {
      this.stats[kind].longestSyncMs = Math.max(this.stats[kind].longestSyncMs, this.deps.syncClock() - resumed);
      this.stats[kind].runs++;
      this.stats[kind].durationsMs.push(this.deps.now() - started);
      this.running.delete(kind);
    }
  }

  private async compute(kind: RefreshKind, sql: string): Promise<StatisticsSnapshot | null> {
    const asOf = this.deps.now();
    try {
      const body = JSON.stringify(await this.deps.query(sql));
      this.stats[kind].largestBodyBytes = Math.max(this.stats[kind].largestBodyBytes, body.length);
      return { body, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`, asOf };
    } catch (e) {
      this.stats[kind].failedQueries++;
      logger.err(`ordpool statistics snapshot query failed: ${e instanceof Error ? e.message : e}`, 'Ordpool');
      return null;
    }
  }

  /** One line for the journal: per kind runs, skipped ticks, failed queries, run duration median and max. Resets the counters. */
  statsLine(): string {
    const part = (kind: RefreshKind): string => {
      const s = this.stats[kind];
      const sorted = [...s.durationsMs].sort((a, b) => a - b);
      const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
      const max = sorted.length ? sorted[sorted.length - 1] : 0;
      return `${kind} runs=${s.runs} skipped=${s.skipped} failed queries=${s.failedQueries} median=${median}ms max=${max}ms`
        + ` longest sync=${Math.round(s.longestSyncMs)}ms largest body=${s.largestBodyBytes}B`;
    };
    const line = `ordpool statistics snapshots: ${this.store.size} charts; ${part('rollup')}; ${part('live')}`;
    this.stats = { rollup: emptyRunStats(), live: emptyRunStats() };
    return line;
  }
}

function emptyRunStats(): RunStats {
  return { runs: 0, skipped: 0, failedQueries: 0, durationsMs: [], longestSyncMs: 0, largestBodyBytes: 0 };
}

/** The loop delay (ns, from perf_hooks) and GC pauses (ms) of one log interval, as one journal line. */
export function eventLoopLine(delay: { max: number; p99: number }, gcPausesMs: number[]): string {
  const ms = (ns: number) => Math.round(ns / 1e6);
  const gcMax = gcPausesMs.length ? Math.round(Math.max(...gcPausesMs)) : 0;
  const gcTotal = Math.round(gcPausesMs.reduce((a, b) => a + b, 0));
  return `ordpool event loop: delay max=${ms(delay.max)}ms p99=${ms(delay.p99)}ms; gc pauses=${gcPausesMs.length} max=${gcMax}ms total=${gcTotal}ms`;
}

/** Logs `eventLoopLine` every `intervalMs`, then resets. The timer does not keep the process alive. */
function startEventLoopLog(intervalMs: number): void {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let gc: number[] = [];
  new PerformanceObserver((list) => { for (const e of list.getEntries()) { gc.push(e.duration); } }).observe({ entryTypes: ['gc'] });
  setInterval(() => {
    logger.info(eventLoopLine({ max: delay.max, p99: delay.percentile(99) }, gc), 'Ordpool');
    delay.reset();
    gc = [];
  }, intervalMs).unref?.();
}

export default new OrdpoolStatisticsSnapshots();
