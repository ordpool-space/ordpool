import { NextFunction, Request, Response } from 'express';
import { ClassLimits, EsploraProxyLimiter } from './esplora-proxy-limits';
import { SingleFlightCache } from './single-flight-cache';

// HACK -- Ordpool: guards and a shared cache for the mining aggregation routes
// (`mining-routes.ts`). Every one of them runs a GROUP BY over the whole
// `blocks` table (plus prices, audits or difficulty rows), and none has a
// result cache upstream. Without these guards a request can pick its own cost:
// an unknown interval falls through `Common.getSqlInterval` to the all-time
// aggregation, `reward-stats/:blockCount` passes any count to `LIMIT ?`, and
// `blocks/fees?from&to` puts any window into the query. Same attack shape as the pools-stats incident of
// 2026-09-07.

/** The intervals the ordpool.space charts send (`Common.getSqlInterval` plus `all`). */
export const MINING_INTERVALS: ReadonlySet<string> = new Set(['24h', '3d', '1w', '1m', '3m', '6m', '1y', '2y', '3y', '4y', 'all']);

/** Express guard for a route with `:interval`: anything outside MINING_INTERVALS is 400. */
export function miningIntervalGuard(req: Request, res: Response, next: NextFunction): void {
  if (!MINING_INTERVALS.has(req.params.interval)) {
    res.status(400).type('text/plain').send('Unknown interval.');
    return;
  }
  next();
}

/**
 * Largest `reward-stats/:blockCount`: one difficulty epoch. ordpool.space asks
 * for 144 (`api.service.ts` getRewardStats$).
 */
export const MAX_REWARD_STATS_BLOCKS = 2016;

/** The block count of `reward-stats/:blockCount`, or null when it is not 1 to MAX_REWARD_STATS_BLOCKS digits-only. */
export function parseRewardStatsBlockCount(raw: string): number | null {
  if (!/^[0-9]{1,4}$/.test(raw)) { return null; }
  const n = Number(raw);
  return n >= 1 && n <= MAX_REWARD_STATS_BLOCKS ? n : null;
}

/** Smallest step a `blocks/fees?from&to` window is widened to. */
export const FEES_TIMESPAN_STEP_S = 3600;

/** Unix time of block 0; no block is older. */
export const FIRST_BLOCK_TIME_S = 1231006505;

const DAY_S = 24 * 3600;

/**
 * The step a window of `seconds` is widened to: the width of its groups in the
 * answer (`mining.ts` getTimeRangeFromTimespan), at least an hour. A bound
 * inside a group would only cut that group.
 */
export function feesTimespanStep(seconds: number): number {
  if (seconds > DAY_S * 365 * 4) { return DAY_S; }
  if (seconds > DAY_S * 365 * 2) { return 12 * 3600; }
  if (seconds > DAY_S * 30 * 6) { return 8 * 3600; }
  if (seconds > DAY_S * 30 * 3) { return 3 * 3600; }
  if (seconds > DAY_S * 30) { return 2 * 3600; }
  return FEES_TIMESPAN_STEP_S;
}

/**
 * The window of `blocks/fees?from&to` in unix seconds, widened to whole steps
 * (from down, to up), so a zooming chart reuses a handful of keys. It starts
 * at the first block at the earliest and ends with the current step at the
 * latest. Null when a bound is not a positive integer, when from is after to,
 * and when the window lies before the first block or in the future.
 */
export function parseFeesTimespan(fromRaw: unknown, toRaw: unknown, nowS: number): { from: number; to: number } | null {
  if (typeof fromRaw !== 'string' || typeof toRaw !== 'string') { return null; }
  if (!/^[0-9]{1,10}$/.test(fromRaw) || !/^[0-9]{1,10}$/.test(toRaw)) { return null; }
  const from = Number(fromRaw);
  const to = Number(toRaw);
  if (from < 1 || from > to || from > nowS || to < FIRST_BLOCK_TIME_S) { return null; }
  const first = Math.max(from, FIRST_BLOCK_TIME_S);
  const last = Math.min(to, nowS);
  const step = feesTimespanStep(last - first);
  return { from: Math.floor(first / step) * step, to: Math.ceil(last / step) * step };
}

/**
 * Result cache for the aggregations: one computation per key at a time,
 * stale-while-revalidate after the TTL. The TTL equals the edge `s-maxage` the
 * cache-policy middleware sets on `/api/v1/mining/` (120 s), so the origin
 * computes each key at most about once per edge period.
 */
export const MINING_AGGREGATE_TTL_MS = 120 * 1000;
const aggregates = new SingleFlightCache<unknown>(MINING_AGGREGATE_TTL_MS, 'mining aggregate');

/** Serve `compute()` for `key` through the shared aggregation cache. */
export function cachedMiningAggregate<T>(key: string, compute: () => Promise<T>): Promise<T> {
  return aggregates.get(key, compute) as Promise<T>;
}

/**
 * The windows of `blocks/fees?from&to` are free to choose, so they have a cache
 * of their own and never push the fixed intervals out of the one above. At most
 * two of them are computed at once, one per client; further ones wait.
 */
export const FEES_SPAN_LIMITS: ClassLimits = { concurrency: 2, perClient: 1, maxWaitMs: 10_000, maxQueue: 20 };
export const FEES_SPAN_MAX_ENTRIES = 50;
export const FEES_SPAN_RETRY_AFTER_S = 5;
const feesSpans = new SingleFlightCache<unknown>(MINING_AGGREGATE_TTL_MS, 'fees window', FEES_SPAN_MAX_ENTRIES);
const feesSpanLimiter = new EsploraProxyLimiter({ fees: FEES_SPAN_LIMITS });

/** No computation became free within the wait. Answer 503 with Retry-After. */
export class MiningAggregateBusyError extends Error {
  constructor() {
    super('fees window computations busy');
    this.name = 'MiningAggregateBusyError';
  }
}

/** Serve `compute()` for a window of `parseFeesTimespan`; `client` is the visitor it is computed for. */
export function cachedFeesSpan<T>(span: { from: number; to: number }, client: string, compute: () => Promise<T>): Promise<T> {
  return feesSpans.get(`${span.from}|${span.to}`, async () => {
    const release = await feesSpanLimiter.acquire('fees', client).granted;
    if (!release) { throw new MiningAggregateBusyError(); }
    try {
      return await compute();
    } finally {
      release();
    }
  }) as Promise<T>;
}

/** Windows kept now (test hook). */
export function __feesSpanEntries(): number { return feesSpans.size; }

/** Drop all cached aggregates (test hook). */
export function __resetMiningAggregates(): void {
  aggregates.clear();
  feesSpans.clear();
}
