import DB from '../../../database';
import { OrdpoolStatsDaily, REFRESH_INTERVAL_MS, SATELLITE_ROLLUPS } from './ordpool-stats-daily';

jest.mock('../../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../../../logger', () => ({ __esModule: true, default: { info: jest.fn(), notice: jest.fn(), err: jest.fn(), warn: jest.fn() } }));

const MAIN = 'ordpool_stats_daily';
const ATOMICALS = 'ordpool_stats_atomical_op_daily';
const TABLES = [MAIN, ...SATELLITE_ROLLUPS.map((c) => c.rollupTable)];

/**
 * The database as the refresh sees it: per table the row count `COUNT(*)`
 * answers, and what an INSERT into it does (succeed, fail, or hang).
 * Rows are about the table, never about recent days: readiness does not
 * read them.
 */
function database(rows: Record<string, number>, insert: Record<string, 'ok' | 'fail' | 'hang'> = {}) {
  (DB.query as jest.Mock).mockImplementation(async (q: string | { sql: string }) => {
    const sql = typeof q === 'string' ? q : q.sql;
    const count = sql.match(/SELECT COUNT\(\*\) AS c FROM (\w+)/);
    if (count) return [[{ c: rows[count[1]] ?? 0 }]];
    const into = sql.match(/INSERT INTO (\w+)/);
    if (into) {
      const mode = insert[into[1]] ?? 'ok';
      if (mode === 'fail') throw new Error('insert failed');
      if (mode === 'hang') return new Promise(() => undefined);
      rows[into[1]] = Math.max(rows[into[1]] ?? 0, 1);
      return [{}];
    }
    throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
  });
}

function clock() {
  let t = 1_800_000_000_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

const filled = () => Object.fromEntries(TABLES.map((t) => [t, 500]));

describe('OrdpoolStatsDaily.isReady', () => {
  beforeEach(() => (DB.query as jest.Mock).mockReset());

  it('right after boot a table with rows is ready before its first refresh, one look per table', async () => {
    database(filled());
    const daily = new OrdpoolStatsDaily(clock().now);
    expect(await daily.isReady(MAIN)).toBe(true);
    expect(await daily.isReady(ATOMICALS)).toBe(true);
    expect(await daily.isReady(ATOMICALS)).toBe(true);
    const counts = (DB.query as jest.Mock).mock.calls.filter(([q]) => /COUNT\(\*\)/.test(String(q)));
    expect(counts).toHaveLength(2);
  });

  it('right after boot an empty table is not ready', async () => {
    database({ ...filled(), [ATOMICALS]: 0 });
    const daily = new OrdpoolStatsDaily(clock().now);
    expect(await daily.isReady(ATOMICALS)).toBe(false);
  });

  it('without any refresh the boot grace ends two intervals after boot', async () => {
    const c = clock();
    database(filled());
    const daily = new OrdpoolStatsDaily(c.now);
    c.advance(2 * REFRESH_INTERVAL_MS);
    expect(await daily.isReady(MAIN)).toBe(true);
    c.advance(1);
    expect(await daily.isReady(MAIN)).toBe(false);
  });

  it('a database that cannot answer at boot means not ready', async () => {
    (DB.query as jest.Mock).mockRejectedValue(new Error('down'));
    const daily = new OrdpoolStatsDaily(clock().now);
    expect(await daily.isReady(MAIN)).toBe(false);
  });

  it('a backfilled, freshly refreshed rollup is ready without rows from recent days', async () => {
    // The atomicals rollup has rows (its backfill), none from the last days:
    // readiness does not ask the data, so no query about recent days is made.
    database(filled());
    const daily = new OrdpoolStatsDaily(clock().now);
    await daily.refreshAll();
    (DB.query as jest.Mock).mockClear();
    expect(await daily.isReady(ATOMICALS)).toBe(true);
    expect(await daily.isReady(MAIN)).toBe(true);
    expect(DB.query).not.toHaveBeenCalled();
  });

  it('an empty table is ready once its backfill completed', async () => {
    database({ ...filled(), [ATOMICALS]: 0 });
    const daily = new OrdpoolStatsDaily(clock().now);
    await daily.refreshAll();
    expect(await daily.isReady(ATOMICALS)).toBe(true);
  });

  it('is not ready while a backfill is still running, even if the last refresh is recent', async () => {
    const c = clock();
    const rows = filled();
    database(rows);
    const daily = new OrdpoolStatsDaily(c.now);
    await daily.refreshAll();
    expect(await daily.isReady(ATOMICALS)).toBe(true);
    // The table is emptied (truncated, recreated): the next refresh starts a
    // full backfill that has not finished, while the last refresh is a minute old.
    rows[ATOMICALS] = 0;
    database(rows, { [ATOMICALS]: 'hang' });
    c.advance(60_000);
    void daily.refreshAll();
    await new Promise((r) => setImmediate(r));
    expect(await daily.isReady(ATOMICALS)).toBe(false);
    expect(await daily.isReady(MAIN)).toBe(true);
  });

  it('is not ready after a failed backfill', async () => {
    database({ ...filled(), [ATOMICALS]: 0 }, { [ATOMICALS]: 'fail' });
    const daily = new OrdpoolStatsDaily(clock().now);
    await expect(daily.refreshAll()).rejects.toThrow('insert failed');
    expect(await daily.isReady(ATOMICALS)).toBe(false);
  });

  it('is ready for two refresh intervals after the last refresh, then not', async () => {
    const c = clock();
    database(filled());
    const daily = new OrdpoolStatsDaily(c.now);
    await daily.refreshAll();
    c.advance(2 * REFRESH_INTERVAL_MS);
    expect(await daily.isReady(MAIN)).toBe(true);
    c.advance(1);
    expect(await daily.isReady(MAIN)).toBe(false);
    await daily.refreshAll();
    expect(await daily.isReady(MAIN)).toBe(true);
  });
});
