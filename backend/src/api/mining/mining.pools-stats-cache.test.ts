/**
 * /api/v1/mining/pools/:interval aggregates blocks x pools x blocks_audits, a
 * query heavy enough to melt a shared MariaDB when requests stack up copies of
 * it. `$getPoolsStats` therefore answers from one snapshot of all intervals:
 * one build at a time, the old snapshot while a new one is built, and request
 * volume never starts more than that. This pins that behaviour.
 *
 * The SUT is `$getPoolsStats` with its cache; the repository that runs the
 * query is the IO boundary and is mocked, as are mining.ts's other imports, so
 * the singleton loads without a DB.
 */
const mockPoolsInfo = jest.fn();
jest.mock('../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../../config', () => ({ __esModule: true, default: { MEMPOOL: { NETWORK: 'mainnet' }, DATABASE: {} } }));
jest.mock('../../logger', () => ({ __esModule: true, default: { err: jest.fn(), debug: jest.fn(), tags: { mining: 'Mining' } } }));
jest.mock('../../repositories/BlocksRepository', () => ({ __esModule: true, default: { $blockCount: jest.fn(async () => 0) } }));
jest.mock('../../repositories/PoolsRepository', () => ({
  __esModule: true,
  default: { $getPoolsInfoPerInterval: () => mockPoolsInfo() },
  POOLS_STATS_INTERVALS: ['24h', '1m', 'all'],
}));
jest.mock('../../repositories/HashratesRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../../repositories/DifficultyAdjustmentsRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../../repositories/BlocksAuditsRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../../repositories/PricesRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../bitcoin/bitcoin-client', () => ({ __esModule: true, default: {} }));
jest.mock('../bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: {} }));
jest.mock('../loading-indicators', () => ({ __esModule: true, default: {} }));

import mining from './mining';
import MiningStatsCache from './mining-stats-cache';

/** One pool row per interval, in the shape of PoolsRepository.$getPoolsInfoPerInterval. */
const info = (counts: Record<string, number>) => Object.fromEntries(['24h', '1m', 'all'].map((i) => [i, counts[i] ? [{
  poolId: 1, name: 'Foundry USA', link: 'https://foundrydigital.com', slug: 'foundryusa', poolUniqueId: 111,
  blockCount: counts[i], emptyBlocks: 0, avgMatchRate: 99.5, avgFeeDelta: 0,
}] : []]));
const blockCount = async (interval: string | null) => (await mining.$getPoolsStats(interval)).blockCount;
const flush = async () => { for (let i = 0; i < 20; i++) { await Promise.resolve(); } };

describe('mining.$getPoolsStats: cache + single-flight', () => {

  beforeEach(() => {
    mockPoolsInfo.mockReset();
    // the singleton gets a fresh cache per test, built as the class builds it
    const m = mining as any;
    m.poolsStatsCache = new MiningStatsCache('poolsStats', m.$queryAllPoolsStats.bind(m), m.constructor.RESYNC_MS);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('collapses concurrent misses into ONE underlying computation (single-flight)', async () => {
    let resolveQuery!: (v: object) => void;
    mockPoolsInfo.mockImplementation(() => new Promise((r) => { resolveQuery = r; }));

    // 100 concurrent requests fired while the first computation is still pending
    const calls = Array.from({ length: 100 }, () => blockCount('1m'));
    await flush();
    resolveQuery(info({ '1m': 7 }));

    expect(await Promise.all(calls)).toEqual(Array(100).fill(7));
    expect(mockPoolsInfo).toHaveBeenCalledTimes(1);
  });

  it('serves a cached result without recomputing', async () => {
    mockPoolsInfo.mockResolvedValue(info({ '1m': 7 }));

    const first = await mining.$getPoolsStats('1m');
    const second = await mining.$getPoolsStats('1m');

    expect(mockPoolsInfo).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('answers every interval with its own numbers from the one computation', async () => {
    mockPoolsInfo.mockResolvedValue(info({ '24h': 3, '1m': 7, all: 21 }));

    expect([await blockCount('1m'), await blockCount('24h'), await blockCount(null)]).toEqual([7, 3, 21]);
    expect(mockPoolsInfo).toHaveBeenCalledTimes(1);
  });

  it('answers unknown/rotating intervals with the all-time numbers and no query of their own', async () => {
    mockPoolsInfo.mockResolvedValue(info({ '1m': 7, all: 21 }));

    expect([await blockCount('rand1'), await blockCount('rand2'), await blockCount('deadbeef'), await blockCount(null)]).toEqual([21, 21, 21, 21]);
    expect(mockPoolsInfo).toHaveBeenCalledTimes(1);
  });

  it('serves the STALE value immediately once the snapshot is too old, refreshing in the background', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let resolveRefresh!: (v: object) => void;
    mockPoolsInfo
      .mockResolvedValueOnce(info({ '1m': 7 }))
      .mockImplementationOnce(() => new Promise((r) => { resolveRefresh = r; }));

    expect(await blockCount('1m')).toBe(7);                // cold start: awaits the query

    jest.setSystemTime(new Date('2026-01-01T00:09:59Z'));  // within the 10 minutes
    expect(await blockCount('1m')).toBe(7);
    expect(mockPoolsInfo).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-01-01T00:10:00Z'));  // too old
    expect([await blockCount('1m'), await blockCount('1m')]).toEqual([7, 7]); // no wait for the running query
    expect(mockPoolsInfo).toHaveBeenCalledTimes(2);        // one refresh for both requests

    resolveRefresh(info({ '1m': 8 }));
    await flush();
    expect(await blockCount('1m')).toBe(8);
    expect(mockPoolsInfo).toHaveBeenCalledTimes(2);
  });

  it('does NOT cache a failed computation and retries on the next call', async () => {
    mockPoolsInfo
      .mockRejectedValueOnce(new Error('db storm'))
      .mockResolvedValueOnce(info({ '1m': 7 }));

    await expect(mining.$getPoolsStats('1m')).rejects.toThrow('db storm');
    // in-flight cleared + error not cached → retry recomputes and succeeds
    expect(await blockCount('1m')).toBe(7);
    expect(mockPoolsInfo).toHaveBeenCalledTimes(2);
  });
});
