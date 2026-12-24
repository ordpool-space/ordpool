import { Request, Response } from 'express';
import logger from '../../../logger';
import generalOrdpoolRoutes from './ordpool.routes';
import ordpoolStatisticsApi from './ordpool-statistics.api';
import ordpoolStatisticsSnapshots from './ordpool-statistics-snapshots';
import { CHART_METRICS, isChartType, SATELLITE_ROLLUPS } from './ordpool-stats-daily';

// What a failing database might put into an error: table and column names.
const DETAIL = "ER_BAD_FIELD_ERROR: Unknown column 'secret_col' in 'ordpool_stats'";

// Every collaborator a handler reaches rejects with DETAIL, whatever it calls.
function rejectingModule(): Record<string, jest.Mock> {
  return new Proxy({}, { get: () => jest.fn().mockRejectedValue(new Error(DETAIL)) }) as Record<string, jest.Mock>;
}

jest.mock('../../../logger', () => ({ __esModule: true, default: { err: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('../../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../../blocks', () => ({ __esModule: true, default: { getCurrentBlockHeight: jest.fn() } }));
jest.mock('../../ordpool-missing-stats', () => ({ __esModule: true, default: { getLastSuccessAt: jest.fn(), getBlocksPerMinute: jest.fn() } }));
jest.mock('../../ordpool-alkanes-metadata', () => ({ ...jest.requireActual('../../ordpool-alkanes-metadata'), __esModule: true, default: { $getAlkaneMetadata: jest.fn() } }));
jest.mock('../../bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: {} }));
jest.mock('../../../repositories/OrdpoolBlocksRepository', () => ({ __esModule: true, default: rejectingModule() }));
jest.mock('../../../repositories/OrdpoolSkippedBlocksRepository', () => ({ __esModule: true, default: rejectingModule() }));
jest.mock('../../../repositories/OrdpoolOtsRepository', () => ({ __esModule: true, default: rejectingModule() }));
jest.mock('./ordpool-inscriptions.api', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-stamps.api', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-atomicals.api', () => ({ __esModule: true, default: {} }));
// The route asks the statistics API which chart types exist; the answer is the
// real one (isChartType over CHART_METRICS and SATELLITE_ROLLUPS).
jest.mock('./ordpool-statistics.api', () => ({
  __esModule: true,
  default: {
    getOrdpoolStatistics: jest.fn(),
    isChartType: (type: string) => jest.requireActual('./ordpool-stats-daily').isChartType(type),
  },
}));
// The statistics route answers from precomputed charts; each test sets what
// the store holds.
jest.mock('./ordpool-statistics-snapshots', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('../../../config', () => ({
  __esModule: true,
  default: { MEMPOOL: { NETWORK: 'mainnet', API_URL_PREFIX: '/api/v1/' }, HIDDEN: { INSCRIPTIONS: [] } },
}));

function makeRes() {
  const res: Partial<Response> = {};
  res.setHeader = jest.fn();
  res.header = jest.fn().mockImplementation(() => res);
  res.status = jest.fn().mockImplementation(() => res);
  res.json = jest.fn().mockImplementation(() => res);
  res.send = jest.fn().mockImplementation(() => res);
  res.type = jest.fn().mockImplementation(() => res);
  res.end = jest.fn().mockImplementation(() => res);
  return res as Response & { status: jest.Mock; send: jest.Mock; json: jest.Mock; type: jest.Mock; end: jest.Mock };
}

const TXID = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799';
const routes = generalOrdpoolRoutes as unknown as Record<string, (req: Request, res: Response) => Promise<void>>;

describe('a failing handler answers 500 without the cause, which goes to the log', () => {
  beforeEach(() => {
    (logger.err as jest.Mock).mockClear();
    (ordpoolStatisticsApi.getOrdpoolStatistics as jest.Mock).mockRejectedValue(new Error(DETAIL));
    const alkanes = jest.requireMock('../../ordpool-alkanes-metadata').default;
    (alkanes.$getAlkaneMetadata as jest.Mock).mockRejectedValue(new Error(DETAIL));
  });

  it.each([
    ['$getOtsCalendars', {}, {}],
    ['$getOtsRecent', {}, { limit: '10' }],
    ['$getOtsBlock', { height: '840000' }, {}],
    ['$getOtsTx', { txid: TXID }, {}],
    ['$getIndexerProgress', {}, {}],
    ['$getAlkaneMetadata', { block: '2', tx: '0' }, {}],
  ])('%s', async (handler, params, query) => {
    const res = makeRes();
    await routes[handler]({ params, query, headers: {} } as unknown as Request, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('Internal server error.');
    expect(JSON.stringify([res.send.mock.calls, res.json.mock.calls])).not.toContain('secret_col');
    expect(logger.err).toHaveBeenCalledWith(`${handler} failed: ${DETAIL}`, 'Ordpool');
  });
});

describe('the statistics route and the chart type from the URL', () => {
  beforeEach(() => {
    (ordpoolStatisticsApi.getOrdpoolStatistics as jest.Mock).mockReset().mockResolvedValue([]);
    (ordpoolStatisticsSnapshots.get as jest.Mock).mockReset().mockReturnValue({ body: '[]', etag: '"e"', asOf: 0 });
  });

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'no-such-chart', ''])(
    'answers 400 for %j and queries nothing',
    async (type) => {
      const res = makeRes();
      await routes.$getOrdpoolStatistics({ params: { type, interval: '24h', aggregation: 'block' } } as unknown as Request, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Unknown chart type.');
      expect(ordpoolStatisticsApi.getOrdpoolStatistics).not.toHaveBeenCalled();
      expect(ordpoolStatisticsSnapshots.get).not.toHaveBeenCalled();
    },
  );

  it('serves every rollup and satellite chart type', async () => {
    const types = [...Object.keys(CHART_METRICS), ...SATELLITE_ROLLUPS.map((c) => c.chartType)];
    expect(types).toEqual(expect.arrayContaining(['mints', 'fees', 'rune-activity', 'atomical-ops', 'counterparty-messages', 'ots']));
    for (const type of types) {
      const res = makeRes();
      await routes.$getOrdpoolStatistics({ params: { type, interval: '24h', aggregation: 'block' } } as unknown as Request, res);
      expect({ type, status: res.status.mock.calls }).toEqual({ type, status: [] });
      expect(ordpoolStatisticsSnapshots.get).toHaveBeenLastCalledWith(type, '24h', 'block');
      expect(res.send).toHaveBeenCalledWith('[]');
    }
  });
});

describe('the statistics route and the interval and aggregation from the URL', () => {
  beforeEach(() => {
    (ordpoolStatisticsApi.getOrdpoolStatistics as jest.Mock).mockReset().mockResolvedValue([]);
    (ordpoolStatisticsSnapshots.get as jest.Mock).mockReset().mockReturnValue({ body: '[]', etag: '"e"', asOf: 0 });
  });

  const get = async (interval: string, aggregation: string) => {
    const res = makeRes();
    await routes.$getOrdpoolStatistics({ params: { type: 'mints', interval, aggregation } } as unknown as Request, res);
    return res;
  };

  // Unknown values never reach getSqlInterval, which throws for them (a 500)
  // or, for `5y` and `9999y`, matches its pattern and runs a query.
  it.each(['ALL', '5y', '9999y', '0h', '24H', '1h; DROP TABLE x', '', 'constructor'])(
    'answers 400 for the interval %j and queries nothing',
    async (interval) => {
      const res = await get(interval, 'block');
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Unknown interval.');
      expect(ordpoolStatisticsApi.getOrdpoolStatistics).not.toHaveBeenCalled();
      expect(ordpoolStatisticsSnapshots.get).not.toHaveBeenCalled();
    },
  );

  it.each(['minute', 'BLOCK', '', 'constructor'])(
    'answers 400 for the aggregation %j and queries nothing',
    async (aggregation) => {
      const res = await get('24h', aggregation);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Unknown aggregation.');
      expect(ordpoolStatisticsApi.getOrdpoolStatistics).not.toHaveBeenCalled();
      expect(ordpoolStatisticsSnapshots.get).not.toHaveBeenCalled();
    },
  );

  // What ordpool.space sends (no other site calls this route): the interval
  // selector of ordpool-stats.component.html, the nav and footer link
  // (24h/hour), the page's defaults (1h/block) and its aggregation selector.
  it('serves every interval and aggregation the ordpool.space stats page sends', async () => {
    for (const interval of ['1h', '24h', '1w', '1m', '3m', '6m', '1y', '2y', '3y', '4y', 'all']) {
      for (const aggregation of ['block', 'hour', 'day']) {
        const res = await get(interval, aggregation);
        expect({ interval, aggregation, status: res.status.mock.calls }).toEqual({ interval, aggregation, status: [] });
        expect(ordpoolStatisticsSnapshots.get).toHaveBeenLastCalledWith('mints', interval, aggregation);
        expect(res.send).toHaveBeenCalledWith('[]');
      }
    }
  });

  it('serves the declared intervals and aggregations the page does not offer', async () => {
    for (const [interval, aggregation] of [['2h', 'week'], ['6h', 'month'], ['12h', 'year'], ['1d', 'day'], ['3d', 'block'], ['7d', 'hour'], ['2w', 'day'], ['3w', 'day']]) {
      const res = await get(interval, aggregation);
      expect({ interval, aggregation, status: res.status.mock.calls }).toEqual({ interval, aggregation, status: [] });
    }
  });
});

describe('CHART_METRICS', () => {
  it('has no prototype, so a key from the URL cannot reach Object members', () => {
    expect(Object.getPrototypeOf(CHART_METRICS)).toBeNull();
    expect(CHART_METRICS['constructor']).toBeUndefined();
    expect(isChartType('constructor')).toBe(false);
  });
});

// The statistics route over HTTP with the cache-policy middleware in front, as
// in index.ts: the body is the precomputed one, byte for byte.
describe('the statistics route answers from precomputed charts', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const express = require('express');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const request = require('supertest');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { loopback } = require('../../../__tests__/loopback-test-utils');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ordpoolCachePolicy } = require('../../../ordpool-cache-policy-middleware');
  const app = express();
  app.use(ordpoolCachePolicy);
  generalOrdpoolRoutes.initRoutes(app);
  const URL = '/api/v1/ordpool/statistics/mints/24h/hour';
  const BODY = '[{"minHeight":1,"maxHeight":2,"minTime":10,"maxTime":20,"inscriptionMints":"3"}]';
  const AS_OF = Date.UTC(2026, 11, 11, 12, 0, 0);
  const CACHE = 'public, max-age=30, s-maxage=60, stale-while-revalidate=60';

  beforeEach(() => (ordpoolStatisticsSnapshots.get as jest.Mock).mockReset().mockReturnValue({ body: BODY, etag: '"abc"', asOf: AS_OF }));

  it('before the first precompute: 503 with Retry-After, nothing cached', async () => {
    (ordpoolStatisticsSnapshots.get as jest.Mock).mockReturnValue(undefined);
    const r = await request(await loopback(app)).get(URL);
    expect([r.status, r.text, r.headers['retry-after'], r.headers['cache-control']]).toEqual([503, 'Statistics are being prepared.', '10', undefined]);
  });

  it('200: the precomputed body unchanged, its ETag and time, a minute at the edge', async () => {
    const r = await request(await loopback(app)).get(URL);
    expect(r.status).toBe(200);
    expect(r.text).toBe(BODY);
    expect(r.headers['content-type']).toMatch(/^application\/json/);
    expect(r.headers.etag).toBe('"abc"');
    expect(r.headers['last-modified']).toBe('Fri, 11 Dec 2026 12:00:00 GMT');
    expect(r.headers['x-ordpool-stats-as-of']).toBe('2026-12-11T12:00:00.000Z');
    expect(r.headers['cache-control']).toBe(CACHE);
    expect(ordpoolStatisticsSnapshots.get).toHaveBeenCalledWith('mints', '24h', 'hour');
  });

  it('If-None-Match with the current ETag (strong or weak, in a list): 304 without a body, same Cache-Control', async () => {
    for (const inm of ['"abc"', 'W/"abc"', '"old", "abc"']) {
      const r = await request(await loopback(app)).get(URL).set('If-None-Match', inm);
      expect([inm, r.status, r.text, r.headers['cache-control'], r.headers.etag]).toEqual([inm, 304, '', CACHE, '"abc"']);
    }
  });

  it('If-None-Match with another ETag: 200 with the body', async () => {
    const r = await request(await loopback(app)).get(URL).set('If-None-Match', '"old"');
    expect([r.status, r.text]).toEqual([200, BODY]);
  });
});
