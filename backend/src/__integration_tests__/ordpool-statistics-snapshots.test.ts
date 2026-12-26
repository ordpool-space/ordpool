import DB from '../database';
import ordpoolStatisticsApi from '../api/explorer/_ordpool/ordpool-statistics.api';
import { OrdpoolStatisticsSnapshots } from '../api/explorer/_ordpool/ordpool-statistics-snapshots';
import { CHART_METRICS, OrdpoolStatsDaily } from '../api/explorer/_ordpool/ordpool-stats-daily';
import { AGGREGATIONS, INTERVALS } from '../api/explorer/_ordpool/ordpool-statistics-interface';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * The precomputed statistics answer every chart exactly as the route's live
 * query did: for each type x interval x aggregation, the stored body equals
 * `JSON.stringify` of `getOrdpoolStatistics` (what `res.json` sent), read at the
 * same moment.
 *
 * The fixture has blocks at many ages (minutes to years, several in one hour
 * and one day, two in the same second), every ordpool_stats metric column
 * filled with distinct values, and several rows per block in the satellite
 * tables (two atomical operations, two counterparty message types, two OTS
 * commits), so aggregation over several rows per period is exercised. Ages are
 * chosen away from every window edge, so the minute-precise NOW() cut cannot
 * move a block between the two reads. The newest block always lies on the
 * current day: a rollup window shorter than a day holds only that day, so
 * without a block on it those charts are empty.
 */

/** Block ages in minutes before NOW(). 0-1 are in the same second. */
const AGES_MIN = [7, 7, 25, 50, 95, 200, 410, 800, 1300, 2000, 4000, 9000, 16000, 25000, 60000, 140000, 300000, 600000, 1200000];
const BASE_HEIGHT = 900_000;
const hashOf = (i: number): string => i.toString(16).padStart(64, '0');

const CHART_TYPES = ordpoolStatisticsApi.chartTypes();
const METRIC_COLUMNS = [...new Set(Object.values(CHART_METRICS).flat().map((m) => m.col))];

async function seed(): Promise<void> {
  for (let i = 0; i < AGES_MIN.length; i++) {
    const height = BASE_HEIGHT + AGES_MIN.length - i;
    const hash = hashOf(height);
    await insertTestBlock({ height, hash });
    await DB.query('UPDATE blocks SET blockTimestamp = DATE_SUB(NOW(), INTERVAL ? MINUTE) WHERE hash = ?', [AGES_MIN[i], hash]);
    if (i === 0) {
      // in the first minutes after midnight, 7 minutes ago is still yesterday
      await DB.query('UPDATE blocks SET blockTimestamp = GREATEST(blockTimestamp, CURDATE()) WHERE hash = ?', [hash]);
    }
    if (i === 1) {
      // the same second as block 0
      await DB.query('UPDATE blocks b JOIN blocks o ON o.hash = ? SET b.blockTimestamp = o.blockTimestamp WHERE b.hash = ?', [hashOf(BASE_HEIGHT + AGES_MIN.length), hash]);
    }
    const values = METRIC_COLUMNS.map((_, c) => (i * 37 + c * 11) % 97);
    await DB.query(
      `INSERT INTO ordpool_stats (hash, height, analyser_version, ${METRIC_COLUMNS.join(', ')}) VALUES (?, ?, 1, ${METRIC_COLUMNS.map(() => '?').join(', ')})`,
      [hash, height, ...values],
    );
    for (const [n, op] of [[0, 'dft'], [1, 'nft'], [2, i % 2 ? 'dft' : 'mod']] as const) {
      await DB.query('INSERT INTO ordpool_stats_atomical_op (hash, height, txid, operation) VALUES (?, ?, ?, ?)', [hash, height, `a${i}x${n}`.padEnd(64, '0'), op]);
    }
    for (const [n, type] of [[0, 'issuance'], [1, 'send'], [2, 'send']] as const) {
      await DB.query('INSERT INTO ordpool_stats_counterparty (hash, height, txid, message_type, message_type_id) VALUES (?, ?, ?, ?, ?)', [hash, height, `c${i}x${n}`.padEnd(64, '0'), type, n]);
    }
    for (const n of [0, 1]) {
      await DB.query(
        'INSERT INTO ordpool_stats_ots (txid, calendar, merkle_root, blockhash, blockheight) VALUES (?, ?, ?, ?, ?)',
        [`o${i}x${n}`.padEnd(64, '0'), 'alice', Buffer.alloc(32, i), hash, height],
      );
    }
  }
}

describe('precomputed statistics equal the live query', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
    await cleanupTestData();
    await cleanupOrdpoolStats();
    for (const t of ['ordpool_stats_daily', 'ordpool_stats_atomical_op_daily', 'ordpool_stats_counterparty_daily', 'ordpool_stats_ots_daily']) {
      await DB.query(`TRUNCATE TABLE ${t}`);
    }
    await seed();
  });

  afterAll(async () => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
  });

  test('every type x interval x aggregation, byte for byte', async () => {
    const daily = new OrdpoolStatsDaily();
    await daily.refreshAll(); // full backfill of every rollup table
    const snapshots = new OrdpoolStatisticsSnapshots({
      chartTypes: () => CHART_TYPES,
      plan: (t, i, a) => ordpoolStatisticsApi.planOrdpoolStatistics(t, i, a),
      isReady: (table) => daily.isReady(table),
      query: async (sql) => { const [rows]: any[] = await DB.query(sql); return rows; },
      now: () => Date.now(),
    });
    await snapshots.refresh('rollup');
    await snapshots.refresh('live');

    const mismatches: string[] = [];
    let nonEmpty = 0;
    for (const type of CHART_TYPES) {
      for (const interval of INTERVALS) {
        for (const aggregation of AGGREGATIONS) {
          const live = JSON.stringify(await ordpoolStatisticsApi.getOrdpoolStatistics(type, interval, aggregation));
          const stored = snapshots.get(type, interval, aggregation)?.body;
          if (stored !== live) {
            const sortedEqual = JSON.stringify(JSON.parse(stored ?? '[]').map((r: unknown) => JSON.stringify(r)).sort()) === JSON.stringify(JSON.parse(live).map((r: unknown) => JSON.stringify(r)).sort());
            mismatches.push(`${type}/${interval}/${aggregation}${sortedEqual ? ' (order only)' : ''}`);
          }
          if (live !== '[]') { nonEmpty++; }
        }
      }
    }
    expect(mismatches).toEqual([]);
    // The fixture reaches the charts: almost every combination has rows.
    expect(nonEmpty).toBeGreaterThan(CHART_TYPES.length * INTERVALS.length * AGGREGATIONS.length * 0.9);
  }, 600_000);

  test('a new block shows up after a live refresh, the stale body is replaced', async () => {
    const snapshots = new OrdpoolStatisticsSnapshots({
      chartTypes: () => CHART_TYPES,
      plan: (t, i, a) => ordpoolStatisticsApi.planOrdpoolStatistics(t, i, a),
      isReady: async () => true,
      query: async (sql) => { const [rows]: any[] = await DB.query(sql); return rows; },
      now: () => Date.now(),
    });
    await snapshots.refresh('live');
    const before = snapshots.get('mints', '1h', 'block');
    const height = BASE_HEIGHT + 100;
    const hash = hashOf(height);
    await insertTestBlock({ height, hash });
    // One second after the newest block of the fixture, whose age depends on the time of day.
    await DB.query('UPDATE blocks b JOIN blocks o ON o.hash = ? SET b.blockTimestamp = DATE_ADD(o.blockTimestamp, INTERVAL 1 SECOND) WHERE b.hash = ?', [hashOf(BASE_HEIGHT + AGES_MIN.length), hash]);
    await DB.query(`INSERT INTO ordpool_stats (hash, height, analyser_version, ${METRIC_COLUMNS.join(', ')}) VALUES (?, ?, 1, ${METRIC_COLUMNS.map(() => '5').join(', ')})`, [hash, height]);
    await snapshots.refresh('live');
    const after = snapshots.get('mints', '1h', 'block');
    expect(after?.etag).not.toBe(before?.etag);
    expect(JSON.parse(after!.body)[0].maxHeight).toBe(height); // why: the live refresh above fills it
    expect(after?.body).toBe(JSON.stringify(await ordpoolStatisticsApi.getOrdpoolStatistics('mints', '1h', 'block')));

    // A reorg marks that block stale: the next run drops it, equal to the live query again.
    await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [hash]);
    await snapshots.refresh('live');
    const reorged = snapshots.get('mints', '1h', 'block');
    expect(reorged?.body).toBe(before?.body);
    expect(reorged?.body).toBe(JSON.stringify(await ordpoolStatisticsApi.getOrdpoolStatistics('mints', '1h', 'block')));
  });
});
