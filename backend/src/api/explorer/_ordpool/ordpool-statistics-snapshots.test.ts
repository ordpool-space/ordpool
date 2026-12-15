jest.mock('../../../logger', () => ({ __esModule: true, default: { err: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));
jest.mock('../../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../../../config', () => ({ __esModule: true, default: { MEMPOOL: { NETWORK: 'mainnet' } } }));

import ordpoolStatisticsApi from './ordpool-statistics.api';
import { OrdpoolStatisticsSnapshots, SnapshotDeps } from './ordpool-statistics-snapshots';
import { AGGREGATIONS, INTERVALS } from './ordpool-statistics-interface';
import { LoopStallMonitor } from '../../_ordpool/loop-stall-monitor';
import { performance } from 'perf_hooks';

const realPlan: SnapshotDeps['plan'] = (t, i, a) => ordpoolStatisticsApi.planOrdpoolStatistics(t, i, a);
const CHART_TYPES = ordpoolStatisticsApi.chartTypes();

/** Deps with the real query plan; `query` answers each SQL with its own text, so a body shows which SQL produced it. */
function deps(over: Partial<SnapshotDeps> = {}): SnapshotDeps & { query: jest.Mock; now: jest.Mock } {
  let t = 1_000_000;
  return {
    chartTypes: () => CHART_TYPES,
    plan: realPlan,
    isReady: jest.fn(async () => true),
    query: jest.fn(async (sql: string) => [{ sql: sql.replace(/\s+/g, ' ').trim() }]),
    now: jest.fn(() => (t += 10)),
    ...over,
  } as any;
}

const allCombos = CHART_TYPES.flatMap((type) => INTERVALS.flatMap((interval) => AGGREGATIONS.map((aggregation) => ({ type, interval, aggregation }))));

describe('OrdpoolStatisticsSnapshots', () => {
  test('covers every chart type the route serves', () => {
    expect([...CHART_TYPES].sort()).toEqual(['atomical-ops', 'cat21-stats', 'counterparty-messages', 'fees', 'inscription-compression', 'inscription-sizes',
      'inscription-type-fees', 'inscription-type-sizes', 'inscription-types', 'mints', 'new-tokens', 'ots', 'protocols', 'rune-activity']);
  });

  test('rollup and live together fill every combination; the live kind is exactly the short block and hour windows', async () => {
    const d = deps();
    const s = new OrdpoolStatisticsSnapshots(d);
    await s.refresh('live');
    const live = allCombos.filter((c) => s.get(c.type, c.interval, c.aggregation));
    expect(live).toHaveLength(14 * 16);
    expect(new Set(live.map((c) => `${c.interval}|${c.aggregation}`))).toEqual(new Set([
      ...['1h', '2h', '6h', '12h', '24h', '1d'].map((i) => `${i}|block`),
      ...['1h', '2h', '6h', '12h', '24h', '1d', '3d', '7d', '1w', '2w'].map((i) => `${i}|hour`),
    ]));
    await s.refresh('rollup');
    expect(allCombos.filter((c) => !s.get(c.type, c.interval, c.aggregation))).toEqual([]);
  });

  test('each body is the JSON of the rows of exactly the SQL the route plans, each distinct SQL runs once per run', async () => {
    const d = deps();
    const s = new OrdpoolStatisticsSnapshots(d);
    await s.refresh('rollup');
    await s.refresh('live');
    for (const c of allCombos) {
      const plan = realPlan(c.type, c.interval, c.aggregation);
      expect(s.get(c.type, c.interval, c.aggregation)?.body).toBe(JSON.stringify([{ sql: plan.sql.replace(/\s+/g, ' ').trim() }]));
    }
    const distinct = new Set(allCombos.map((c) => realPlan(c.type, c.interval, c.aggregation).sql));
    expect(d.query).toHaveBeenCalledTimes(distinct.size);
    expect(distinct.size).toBeLessThan(allCombos.length);
  });

  test('a rollup table that is not ready keeps the last body; so does a failing query', async () => {
    let ready = true;
    let fail = false;
    let generation = 0;
    const d = deps({
      isReady: jest.fn(async () => ready),
      query: jest.fn(async () => { if (fail) { throw new Error('db down'); } return [{ generation }]; }),
    });
    const s = new OrdpoolStatisticsSnapshots(d);
    await s.refresh('rollup');
    const first = s.get('mints', '1y', 'day');
    expect(first?.body).toBe('[{"generation":0}]');

    generation = 1;
    ready = false;
    await s.refresh('rollup');
    expect(s.get('mints', '1y', 'day')).toBe(first);

    ready = true;
    fail = true;
    await s.refresh('rollup');
    expect(s.get('mints', '1y', 'day')).toBe(first);
    expect(s.statsLine()).toMatch(/rollup runs=3 skipped=0 failed queries=\d+ /);

    fail = false;
    await s.refresh('rollup');
    expect(s.get('mints', '1y', 'day')?.body).toBe('[{"generation":1}]');
    expect(s.get('mints', '1y', 'day')?.asOf).toBeGreaterThan(first!.asOf); // why: set by the first refresh above
  });

  test('a run that overlaps the running one of its kind is skipped, not queued; the other kind still runs', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const d = deps({ query: jest.fn(async () => { await gate; return []; }) });
    const s = new OrdpoolStatisticsSnapshots(d);
    const first = s.refresh('live');
    expect(await s.refresh('live')).toBe(false);
    const rollup = s.refresh('rollup');
    release();
    expect(await first).toBe(true);
    expect(await rollup).toBe(true);
    expect(s.statsLine()).toMatch(/rollup runs=1 skipped=0 .*; live runs=1 skipped=1 /);
  });

  test('the ETag follows the body: same rows, same tag; other rows, another tag', async () => {
    let rows: unknown[] = [{ a: 1 }];
    const s = new OrdpoolStatisticsSnapshots(deps({ query: jest.fn(async () => rows) }));
    await s.refresh('live');
    const a = s.get('mints', '1h', 'block')!; // why: the live run above fills it
    await s.refresh('live');
    expect(s.get('mints', '1h', 'block')!.etag).toBe(a.etag); // why: filled above
    rows = [{ a: 2 }];
    await s.refresh('live');
    expect(s.get('mints', '1h', 'block')!.etag).not.toBe(a.etag); // why: filled above
    expect(a.etag).toMatch(/^"[A-Za-z0-9_-]{27}"$/);
  });

  test('the journal line: runs, skipped, failed, duration median and max per kind, then reset', async () => {
    // One live chart, so a run reads the clock three times: start, the rows' time, end.
    const clock = [0, 10, 100, 1000, 1010, 1300, 2000, 2010, 2050];
    const s = new OrdpoolStatisticsSnapshots({
      chartTypes: () => CHART_TYPES,
      plan: (t, i, a) => (t === 'mints' && i === '1h' && a === 'block' ? { kind: 'live', sql: 'one' } : { kind: 'rollup', table: 'x', sql: 'r', liveSql: 'r' }),
      isReady: async () => true,
      query: async () => [],
      now: () => clock.shift() ?? 0,
    }, new LoopStallMonitor({ tickMs: 20, reportMs: 50, now: () => 0, log: () => undefined }));
    await s.refresh('live');
    await s.refresh('live');
    await s.refresh('live');
    expect(s.statsLine()).toBe('ordpool statistics snapshots: 1 charts; rollup runs=0 skipped=0 failed queries=0 median=0ms max=0ms top=[]; live runs=3 skipped=0 failed queries=0 median=100ms max=300ms top=[mints|1h|block db=0ms blocked=0ms sync=0ms rows=0 bytes=2, mints|1h|block db=0ms blocked=0ms sync=0ms rows=0 bytes=2, mints|1h|block db=0ms blocked=0ms sync=0ms rows=0 bytes=2]');
    expect(s.statsLine()).toBe('ordpool statistics snapshots: 1 charts; rollup runs=0 skipped=0 failed queries=0 median=0ms max=0ms top=[]; live runs=0 skipped=0 failed queries=0 median=0ms max=0ms top=[]');
  });

  describe('the cost of each query, measured without changing the run', () => {
    // Fake time, so host load moves no measurement. A wait is a timer the test
    // advances past, on time. A synchronous block (rows parsed in the socket
    // handler) moves the clock while no timer can run, so the monitor's drift
    // tick fires that much late, as it does on a blocked loop.
    const busy = (ms: number) => { jest.setSystemTime(Date.now() + ms); };
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let monitor: LoopStallMonitor;
    beforeEach(() => {
      jest.useFakeTimers({ now: 0 });
      monitor = new LoopStallMonitor({ tickMs: 20, reportMs: 50, now: () => Date.now(), log: () => undefined });
      monitor.start();
    });
    afterEach(() => { monitor.stop(); jest.useRealTimers(); });
    /** One live run, its timers advanced until it has settled. */
    const runLive = async (s: OrdpoolStatisticsSnapshots) => {
      const done = s.refresh('live');
      await jest.advanceTimersByTimeAsync(5000);
      await done;
    };

    /** One live chart whose query behaves as `query` does. */
    function oneChart(query: () => Promise<unknown[]>): OrdpoolStatisticsSnapshots {
      return new OrdpoolStatisticsSnapshots(deps({
        plan: (t, i, a) => (t === 'mints' && i === '1h' && a === 'block' ? { kind: 'live', sql: 'one' } : { kind: 'rollup', table: 'x', sql: 'r', liveSql: 'r' }),
        query: jest.fn(query),
      }), monitor);
    }
    const cost = (line: string) => {
      const m = line.match(/live runs=1 .* top=\[mints\|1h\|block db=(\d+)ms blocked=(\d+)ms sync=(\d+)ms rows=(\d+) bytes=(\d+)\]$/);
      if (!m) { throw new Error(`no live cost in: ${line}`); }
      return { db: +m[1], blocked: +m[2], sync: +m[3], rows: +m[4], bytes: +m[5] };
    };

    test('a query that only waits for the database is DB time, not a stall', async () => {
      const s = oneChart(async () => { await wait(150); return [{ a: 1 }, { a: 2 }]; });
      await runLive(s);
      const c = cost(s.statsLine());
      expect(c.db).toBeGreaterThanOrEqual(140);
      expect(c.blocked).toBeLessThan(40);
      expect(c.rows).toBe(2);
      expect(c.bytes).toBe('[{"a":1},{"a":2}]'.length);
    });

    test('a query whose rows are parsed synchronously (busy loop in the parser) is a stall', async () => {
      const s = oneChart(async () => { await wait(10); busy(150); return [{ a: 1 }]; });
      await runLive(s);
      expect(cost(s.statsLine()).blocked).toBeGreaterThanOrEqual(100);
    });

    test('the line keeps the three queries that held the loop longest, longest first', async () => {
      // Blocks far apart compared with the monitor's 20 ms drift tick, so jitter
      // inside one tick cannot swap two neighbours in the ranking.
      const held = [20, 240, 80, 160, 0];
      let n = 0;
      const s = new OrdpoolStatisticsSnapshots(deps({
        plan: (t, i, a) => (t === 'mints' && a === 'block' && held[['1h', '2h', '6h', '12h', '24h'].indexOf(i)] !== undefined
          ? { kind: 'live', sql: i } : { kind: 'rollup', table: 'x', sql: 'r', liveSql: 'r' }),
        query: jest.fn(async () => { await wait(5); busy(held[n++]); return []; }),
      }), monitor);
      await runLive(s);
      const line = s.statsLine();
      const charts = [...line.matchAll(/(mints\|\w+\|block) db=/g)].map((m) => m[1]);
      expect(charts).toEqual(['mints|2h|block', 'mints|12h|block', 'mints|6h|block']);
    });
  });
});
