import { getEmptyStats, getFirstInscriptionHeight, OrdpoolStats } from 'ordpool-parser';

import config from '../config';
import DB from '../database';
import OrdpoolBlocksRepository, { ORDPOOL_STATS_COLUMNS } from '../repositories/OrdpoolBlocksRepository';
import { buildUpsertQuery } from '../api/explorer/_ordpool/ordpool-stats-daily';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * A stale block (blocks.stale = 1, outside the best chain) shares its height
 * with the canonical block. Upstream keeps such rows in `blocks` and filters
 * `stale = 0` in its own queries; the ordpool backfill and charts must do the
 * same, or the stale block's inscriptions, mints and the block itself count
 * a second time on that day.
 */
describe('stale blocks and the ordpool stats (integration, live MariaDB)', () => {
  const HEIGHT = 900_000;
  const DAY = new Date('2026-06-01T12:00:00Z');
  const CANONICAL = '0000000000000000000000000000000000000000000000000000000000c0ffee';
  const STALE = '00000000000000000000000000000000000000000000000000000000005ta1e0';

  const statsWithInscriptionMints = (n: number): OrdpoolStats => {
    const stats = getEmptyStats();
    const col = ORDPOOL_STATS_COLUMNS.find((c) => c.col === 'amounts_inscription_mint');
    if (!col) { throw new Error('amounts_inscription_mint is not an ordpool_stats column'); }
    col.set(stats, n);
    return stats;
  };

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    await DB.query('DELETE FROM ordpool_stats_daily');
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await insertTestBlock({ height: HEIGHT, hash: CANONICAL, blockTimestamp: DAY, poolId });
    await insertTestBlock({ height: HEIGHT, hash: STALE, blockTimestamp: DAY, poolId });
    await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [STALE]);
  });

  afterAll(async () => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
  });

  test('the backfill never picks a stale block', async () => {
    const batch = await OrdpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(HEIGHT, 10);
    expect(batch.map((b) => b.id)).toEqual([CANONICAL]);
    const lowest = await OrdpoolBlocksRepository.getLowestBlockWithoutOrdpoolStats(HEIGHT);
    expect(lowest?.id).toBe(CANONICAL);
  });

  test('a stale block is not counted as a block the backfill still owes', async () => {
    // Keyed by startHeight; a height no other test uses avoids the cache.
    expect(await OrdpoolBlocksRepository.getPendingStatsCount(HEIGHT)).toBe(1);
  });

  test('the daily rollup counts the canonical block only, even if a stale block has a stats row', async () => {
    await OrdpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase({ id: CANONICAL, height: HEIGHT, extras: { ordpoolStats: statsWithInscriptionMints(5) } });
    // A row a stale block may already carry from before the stale filter.
    await OrdpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase({ id: STALE, height: HEIGHT, extras: { ordpoolStats: statsWithInscriptionMints(7) } });

    await DB.query({ sql: buildUpsertQuery(getFirstInscriptionHeight(config.MEMPOOL.NETWORK), ''), timeout: 60_000 });

    const [rows] = await DB.query('SELECT amounts_inscription_mint AS mints, minHeight, maxHeight FROM ordpool_stats_daily WHERE `day` = ?', ['2026-06-01']) as any;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].mints)).toBe(5);
  });
});
