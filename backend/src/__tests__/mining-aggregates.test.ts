import express from 'express';
import request from 'supertest';
import { loopback } from './loopback-test-utils';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));
// The routes' IO boundary: the repositories and the mining service that run
// the SQL. Each answers a fixed value so a test can count the calls.
jest.mock('../api/mining/mining', () => ({
  __esModule: true,
  default: {
    $getPoolsStats: jest.fn().mockResolvedValue({ pools: [] }),
    $getHistoricalBlockFees: jest.fn().mockResolvedValue([]),
    $getBlockFeesTimespan: jest.fn().mockResolvedValue([]),
    $getHistoricalBlockRewards: jest.fn().mockResolvedValue([]),
    $getHistoricalBlockFeeRates: jest.fn().mockResolvedValue([]),
    $getHistoricalBlockSizesAndWeights: jest.fn().mockResolvedValue({ sizes: [], weights: [] }),
    $getPoolsHistoricalHashrate: jest.fn().mockResolvedValue([]),
    $getBlocksHealthHistory: jest.fn().mockResolvedValue([]),
    $getRewardStats: jest.fn().mockResolvedValue({ totalReward: 1 }),
  },
}));
jest.mock('../repositories/BlocksRepository', () => ({ __esModule: true, default: { $blockCount: jest.fn().mockResolvedValue(10) } }));
jest.mock('../repositories/HashratesRepository', () => ({
  __esModule: true,
  default: { $getPoolsWeeklyHashrate: jest.fn().mockResolvedValue([]), $getNetworkDailyHashrate: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../repositories/DifficultyAdjustmentsRepository', () => ({
  __esModule: true,
  default: { $getAdjustments: jest.fn().mockResolvedValue([]), $getRawAdjustments: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../repositories/BlocksAuditsRepository', () => ({ __esModule: true, default: { $getBlocksHealthCount: jest.fn().mockResolvedValue(0) } }));
jest.mock('../api/bitcoin/bitcoin-client', () => ({
  __esModule: true,
  default: { getNetworkHashPs: jest.fn().mockResolvedValue(0), getDifficulty: jest.fn().mockResolvedValue(0) },
}));

import config from '../config';
import miningRoutes, { __resetTotalBlockCountCache } from '../api/mining/mining-routes';
import mining from '../api/mining/mining';
import { __resetMiningAggregates, FEES_TIMESPAN_STEP_S, MINING_INTERVALS, parseFeesTimespan, parseRewardStatsBlockCount } from '../api/_ordpool/mining-aggregates';

const app = express();
miningRoutes.initRoutes(app);
const prefix = config.MEMPOOL.API_URL_PREFIX;
const m = mining as unknown as Record<string, jest.Mock>;

beforeEach(() => {
  __resetMiningAggregates();
  __resetTotalBlockCountCache();
  Object.values(m).forEach((fn) => fn.mockClear());
});

/** Every route with `:interval`, and the mining call its handler makes. */
const INTERVAL_ROUTES: Array<[string, string]> = [
  ['mining/pools/', '$getPoolsStats'],
  ['mining/blocks/fees/', '$getHistoricalBlockFees'],
  ['mining/blocks/rewards/', '$getHistoricalBlockRewards'],
  ['mining/blocks/fee-rates/', '$getHistoricalBlockFeeRates'],
  ['mining/blocks/sizes-weights/', '$getHistoricalBlockSizesAndWeights'],
  ['mining/blocks/predictions/', '$getBlocksHealthHistory'],
  ['mining/hashrate/pools/', '$getPoolsHistoricalHashrate'],
  ['mining/hashrate/', ''],
  ['mining/difficulty-adjustments/', ''],
];

describe('mining intervals', () => {
  test('the accepted intervals are exactly the ones the charts send', () => {
    expect([...MINING_INTERVALS].sort()).toEqual(['1m', '1w', '1y', '24h', '2y', '3d', '3m', '3y', '4y', '6m', 'all']);
  });

  test.each(INTERVAL_ROUTES)('%s<unknown> is 400 and runs no aggregation', async (route, call) => {
    for (const bad of ['5y', '1M', 'ALL', '24h%20', 'all-time', '0']) {
      const res = await request(await loopback(app)).get(prefix + route + bad);
      expect([bad, res.status, res.text]).toEqual([bad, 400, 'Unknown interval.']);
    }
    if (call) { expect(m[call]).not.toHaveBeenCalled(); }
  });

  test.each(INTERVAL_ROUTES)('%s<known> is answered', async (route) => {
    for (const good of ['24h', '3y', 'all']) {
      expect([good, (await request(await loopback(app)).get(prefix + route + good)).status]).toEqual([good, 200]);
    }
  });

  test('mining/blocks/fee-rates/<unknown>/precise is 400 and runs no aggregation, a known interval is answered', async () => {
    const get = async (interval: string) => (await request(await loopback(app)).get(`${prefix}mining/blocks/fee-rates/${interval}/precise`)).status;
    expect([await get('5y'), await get('1M'), await get('0')]).toEqual([400, 400, 400]);
    expect(m.$getHistoricalBlockFeeRates).not.toHaveBeenCalled();
    expect(await get('1w')).toBe(200);
    expect(m.$getHistoricalBlockFeeRates.mock.calls).toEqual([['1w', true]]);
  });

  test('mining/hashrate/pools without an interval is 400, not the all-time network hashrate', async () => {
    const res = await request(await loopback(app)).get(prefix + 'mining/hashrate/pools');
    expect([res.status, res.text]).toEqual([400, 'Unknown interval.']);
  });
});

describe('reward-stats block count', () => {
  test('1 to 2016 digits-only is passed on as a number, anything else is 400 without a query', async () => {
    expect(parseRewardStatsBlockCount('144')).toBe(144);
    expect(parseRewardStatsBlockCount('1')).toBe(1);
    expect(parseRewardStatsBlockCount('2016')).toBe(2016);
    for (const bad of ['0', '2017', '99999', '-1', '1e3', '14.4', '', ' 144', '0x10']) {
      expect([bad, parseRewardStatsBlockCount(bad)]).toEqual([bad, null]);
    }
    expect((await request(await loopback(app)).get(prefix + 'mining/reward-stats/144')).status).toBe(200);
    expect(m.$getRewardStats.mock.calls).toEqual([[144]]);
    const res = await request(await loopback(app)).get(prefix + 'mining/reward-stats/100000');
    expect([res.status, res.text]).toEqual([400, 'blockCount must be an integer from 1 to 2016.']);
    expect(m.$getRewardStats).toHaveBeenCalledTimes(1);
  });
});

describe('blocks/fees?from&to', () => {
  const NOW = 1765450000; // a fixed clock for the pure function

  test('the window is widened to whole hours and to is clamped to the current hour', () => {
    expect(FEES_TIMESPAN_STEP_S).toBe(3600);
    expect(parseFeesTimespan('1700000123', '1700003700', NOW)).toEqual({ from: 1699999200, to: 1700006400 });
    expect(parseFeesTimespan('1699999200', '1700002800', NOW)).toEqual({ from: 1699999200, to: 1700002800 });
    expect(parseFeesTimespan('1700000000', '9999999999', NOW)).toEqual({ from: 1699999200, to: 1765450800 });
  });

  test('a missing, non-numeric, zero or reversed bound is null', () => {
    for (const [f, t] of [[undefined, '1'], ['1', undefined], ['abc', '2'], ['1e9', '2e9'], ['0', '5'], ['10', '9'], ['-5', '9'], ['12345678901', '12345678902']]) {
      expect([f, t, parseFeesTimespan(f, t, NOW)]).toEqual([f, t, null]);
    }
    expect(parseFeesTimespan(['1', '2'], '3', NOW)).toBeNull();
  });

  test('the route answers 400 for a malformed window and queries the widened one', async () => {
    const bad = await request(await loopback(app)).get(prefix + 'mining/blocks/fees?from=10&to=9');
    expect([bad.status, bad.text]).toEqual([400, 'from and to must be unix seconds with from <= to.']);
    expect(m.$getBlockFeesTimespan).not.toHaveBeenCalled();

    expect((await request(await loopback(app)).get(prefix + 'mining/blocks/fees?from=1700000123&to=1700003700')).status).toBe(200);
    expect((await request(await loopback(app)).get(prefix + 'mining/blocks/fees?from=1700000999&to=1700004000')).status).toBe(200);
    // both windows widen to the same hours: one query
    expect(m.$getBlockFeesTimespan.mock.calls).toEqual([[1699999200, 1700006400]]);
  });
});

describe('aggregation cache', () => {
  test('concurrent requests for one interval share one query, another interval gets its own', async () => {
    // The handler joins the shared query before its first await, so once all
    // five requests have entered the route they all wait on the one query.
    // The test waits on that state, not on a time.
    let arrived = 0;
    const counted = express();
    counted.use((_req, _res, next) => { arrived++; next(); });
    miningRoutes.initRoutes(counted);
    let release: ((v: unknown[]) => void) | null = null;
    m.$getHistoricalBlockFees.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const pending = Array.from({ length: 5 }, async () => request(await loopback(counted)).get(prefix + 'mining/blocks/fees/1m').then((r) => r.status));
    while (arrived < 5 || release === null) { await new Promise((r) => setImmediate(r)); }
    expect(m.$getHistoricalBlockFees).toHaveBeenCalledTimes(1);
    (release as (v: unknown[]) => void)([]);
    expect(await Promise.all(pending)).toEqual([200, 200, 200, 200, 200]);
    expect((await request(await loopback(app)).get(prefix + 'mining/blocks/fees/1m')).status).toBe(200);
    expect(m.$getHistoricalBlockFees.mock.calls).toEqual([['1m']]);

    expect((await request(await loopback(app)).get(prefix + 'mining/blocks/fees/1y')).status).toBe(200);
    expect(m.$getHistoricalBlockFees.mock.calls).toEqual([['1m'], ['1y']]);
  });

  test.each([
    ['mining/blocks/rewards/1w', '$getHistoricalBlockRewards'],
    ['mining/blocks/fee-rates/1w', '$getHistoricalBlockFeeRates'],
    ['mining/blocks/fee-rates/1w/precise', '$getHistoricalBlockFeeRates'],
    ['mining/blocks/sizes-weights/1w', '$getHistoricalBlockSizesAndWeights'],
    ['mining/blocks/predictions/1w', '$getBlocksHealthHistory'],
    ['mining/reward-stats/144', '$getRewardStats'],
  ])('%s is computed once for repeated requests (%s)', async (route, call) => {
    for (let i = 0; i < 3; i++) { expect((await request(await loopback(app)).get(prefix + route)).status).toBe(200); }
    expect(m[call]).toHaveBeenCalledTimes(1);
  });
});
