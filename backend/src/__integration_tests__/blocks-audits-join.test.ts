import DB from '../database';
import BlocksRepository from '../repositories/BlocksRepository';
import PoolsRepository from '../repositories/PoolsRepository';
import { cleanupTestData, insertTestBlock, insertTestPool, setupTestDatabase, waitForDatabase } from './test-helpers';

/**
 * `blocks_audits` is keyed by hash (PRIMARY KEY (hash), INDEX (height)). After
 * a reorg both the canonical block and the stale one at the same height can
 * carry an audit. Pool statistics read the canonical block only, so its audit
 * has to be joined by hash: joined by height, the stale block's audit is a
 * second row for the same canonical block.
 */
describe('pool statistics join blocks_audits by hash (real MariaDB)', () => {
  const HEIGHT = 900_000;
  const CANONICAL = 'c'.padStart(64, '0');
  const STALE = '5'.padStart(64, '0');
  let poolId: number;

  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    poolId = await insertTestPool({ name: 'Audit Pool', slug: 'audit-pool' });
    await insertTestBlock({ height: HEIGHT, hash: CANONICAL, poolId });
    await insertTestBlock({ height: HEIGHT, hash: STALE, poolId });
    await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [STALE]);
    await DB.query(
      `INSERT INTO blocks_audits (time, hash, height, missing_txs, added_txs, match_rate, expected_fees)
       VALUES (NOW(), ?, ?, '[]', '[]', ?, ?), (NOW(), ?, ?, '[]', '[]', ?, ?)`,
      [CANONICAL, HEIGHT, 100, 1000, STALE, HEIGHT, 40, 4000],
    );
  });

  afterAll(async () => {
    await cleanupTestData();
  });

  test('$getAvgBlockHealthPerPoolId averages the canonical audit only', async () => {
    expect(await BlocksRepository.$getAvgBlockHealthPerPoolId(poolId)).toBe(100);
  });

  test('$getPoolsInfo counts the canonical block once, with its own audit', async () => {
    const pool = (await PoolsRepository.$getPoolsInfo()).find((p) => p.poolId === poolId);
    expect(pool).toMatchObject({ blockCount: 1, avgMatchRate: 100 });
  });
});
