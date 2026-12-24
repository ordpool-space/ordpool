import DB from '../database';
import mining from '../api/mining/mining';
import BlocksRepository, { FEES_TIMESPAN_MAX_STATEMENT_S } from '../repositories/BlocksRepository';
import { cleanupTestData, insertTestBlock, insertTestPool, setupTestDatabase, waitForDatabase } from './test-helpers';

describe('block fees of a free window (real MariaDB)', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    const poolId = await insertTestPool({ name: 'Fees Pool', slug: 'fees-pool' });
    for (const [height, time, fees] of [[800000, 1700000000, 100], [800001, 1700000600, 300], [800002, 1700100000, 900]]) {
      const hash = String(height).padStart(64, '0');
      await insertTestBlock({ height, hash, poolId });
      await DB.query('UPDATE blocks SET blockTimestamp = FROM_UNIXTIME(?), fees = ? WHERE hash = ?', [time, fees, hash]);
    }
  });

  afterAll(async () => {
    await cleanupTestData();
  });

  test('the blocks of the window, and only those', async () => {
    const rows = await mining.$getBlockFeesTimespan(1699999200, 1700002800) as unknown as Array<Record<string, number>>;
    expect(rows.map((r) => [r.avgHeight, r.timestamp, r.avgFees])).toEqual([[800000, 1700000000, 100], [800001, 1700000600, 300]]);
  });

  test('the database ends the statement by itself, and only this one carries the limit', async () => {
    const seen: string[] = [];
    const real = DB.query.bind(DB);
    const spy = jest.spyOn(DB, 'query').mockImplementation(((q: any, ...rest: any[]) => { seen.push(q); return (real as any)(q, ...rest); }) as any);
    try {
      await BlocksRepository.$getHistoricalBlockFees(1, null, { from: 1699999200, to: 1700002800 });
      await BlocksRepository.$getHistoricalBlockFees(1, null);
    } finally {
      spy.mockRestore();
    }
    expect(seen.map((q) => q.trim().startsWith(`SET STATEMENT max_statement_time=${FEES_TIMESPAN_MAX_STATEMENT_S} FOR SELECT`))).toEqual([true, false]);
    // The same prefix on a statement that takes longer: the server stops it.
    await expect(DB.query('SET STATEMENT max_statement_time=0.2 FOR SELECT COUNT(*) FROM blocks a WHERE SLEEP(1) = 0')).rejects.toMatchObject({ errno: 1969 });
    // The connection is not left with the limit.
    const [rows] = await DB.query<any>('SELECT @@max_statement_time AS t');
    expect(Number(rows[0].t)).toBe(0);
  });
});
