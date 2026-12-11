import { createHash } from 'crypto';
import logger from '../../../logger';
import ordpoolStatisticsApi, { StatisticsPlan } from './ordpool-statistics.api';
import loopStallMonitor, { LoopStallMonitor } from '../../_ordpool/loop-stall-monitor';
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
// Each query is measured, without changing what the run does: its DB time
// (until the rows are there), the event-loop stall while it ran (rows are
// parsed synchronously in the socket handler, which looks like waiting), the
// synchronous time of JSON and ETag after it, rows and bytes. The journal line
// names the three queries of each kind that held the loop longest.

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
}

const defaultDeps: SnapshotDeps = {
  chartTypes: () => ordpoolStatisticsApi.chartTypes(),
  plan: (t, i, a) => ordpoolStatisticsApi.planOrdpoolStatistics(t, i, a),
  isReady: (table) => ordpoolStatisticsApi.isRollupReady(table),
  query: (sql) => ordpoolStatisticsApi.runQuery(sql),
  now: () => Date.now(),
};

/** One query of a run, as measured. */
export interface QueryCost { chart: string; dbMs: number; blockedMs: number; syncMs: number; rows: number; bytes: number }

/** How many queries per kind the journal line names. */
const TOP_QUERIES = 3;

interface RunStats { runs: number; skipped: number; failedQueries: number; durationsMs: number[]; costliest: QueryCost[] }

export class OrdpoolStatisticsSnapshots {
  private readonly store = new Map<string, StatisticsSnapshot>();
  private readonly running = new Set<RefreshKind>();
  private stats: Record<RefreshKind, RunStats> = { rollup: emptyRunStats(), live: emptyRunStats() };

  constructor(
    private readonly deps: SnapshotDeps = defaultDeps,
    private readonly monitor: LoopStallMonitor = loopStallMonitor,
  ) {}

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
  }

  /** `refresh` for a timer or event: an unexpected failure goes to the log. */
  refreshLogged(kind: RefreshKind): Promise<void> {
    return this.monitor.span(`snapshot ${kind} run`, () => this.refresh(kind)).then(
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
    try {
      const bodies = new Map<string, StatisticsSnapshot | null>();
      const ready = new Map<string, boolean>();
      for (const type of this.deps.chartTypes()) {
        for (const interval of INTERVALS) {
          for (const aggregation of AGGREGATIONS) {
            const plan = this.deps.plan(type, interval, aggregation);
            if (plan.kind !== kind) { continue; }
            if (plan.kind === 'rollup') {
              if (!ready.has(plan.table)) { ready.set(plan.table, await this.deps.isReady(plan.table)); }
              if (!ready.get(plan.table)) { continue; }
            }
            if (!bodies.has(plan.sql)) {
              bodies.set(plan.sql, await this.compute(kind, plan.sql, OrdpoolStatisticsSnapshots.key(type, interval, aggregation)));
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
      this.stats[kind].runs++;
      this.stats[kind].durationsMs.push(this.deps.now() - started);
      this.running.delete(kind);
    }
  }

  private async compute(kind: RefreshKind, sql: string, chart: string): Promise<StatisticsSnapshot | null> {
    const asOf = this.deps.now();
    const span = this.monitor.begin(`snapshot ${kind} ${chart}`);
    try {
      const started = this.monitor.clock();
      const rows = await this.deps.query(sql);
      const fetched = this.monitor.clock();
      const body = JSON.stringify(rows);
      const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
      const syncMs = this.monitor.clock() - fetched;
      const { blockedMs } = this.monitor.end(span);
      this.record(kind, { chart, dbMs: fetched - started, blockedMs, syncMs, rows: rows.length, bytes: body.length });
      return { body, etag, asOf };
    } catch (e) {
      this.monitor.end(span);
      this.stats[kind].failedQueries++;
      logger.err(`ordpool statistics snapshot query failed: ${e instanceof Error ? e.message : e}`, 'Ordpool');
      return null;
    }
  }

  /** Keeps the TOP_QUERIES queries of a kind that held the loop longest (stall plus synchronous time). */
  private record(kind: RefreshKind, cost: QueryCost): void {
    const held = (c: QueryCost) => c.blockedMs + c.syncMs;
    const list = this.stats[kind].costliest;
    list.push(cost);
    list.sort((a, b) => held(b) - held(a));
    list.length = Math.min(list.length, TOP_QUERIES);
  }

  /** One line for the journal: per kind runs, skipped ticks, failed queries, run duration median and max, the costliest queries. Resets the counters. */
  statsLine(): string {
    const part = (kind: RefreshKind): string => {
      const s = this.stats[kind];
      const sorted = [...s.durationsMs].sort((a, b) => a - b);
      const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
      const max = sorted.length ? sorted[sorted.length - 1] : 0;
      const top = s.costliest.map((c) => `${c.chart} db=${Math.round(c.dbMs)}ms blocked=${Math.round(c.blockedMs)}ms sync=${Math.round(c.syncMs)}ms rows=${c.rows} bytes=${c.bytes}`).join(', ');
      return `${kind} runs=${s.runs} skipped=${s.skipped} failed queries=${s.failedQueries} median=${median}ms max=${max}ms top=[${top}]`;
    };
    const line = `ordpool statistics snapshots: ${this.store.size} charts; ${part('rollup')}; ${part('live')}`;
    this.stats = { rollup: emptyRunStats(), live: emptyRunStats() };
    return line;
  }
}

function emptyRunStats(): RunStats {
  return { runs: 0, skipped: 0, failedQueries: 0, durationsMs: [], costliest: [] };
}

export default new OrdpoolStatisticsSnapshots();
