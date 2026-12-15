import express from 'express';
import request from 'supertest';
import { loopback } from './loopback-test-utils';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));

import config from '../config';
import miningRoutes from '../api/mining/mining-routes';

/**
 * The per-pool detail endpoints are switched off on api.ordpool.space. They
 * answer 410 Gone, never an empty 200 that reads like a pool without blocks.
 */
describe('pool detail endpoints', () => {
  const app = express();
  miningRoutes.initRoutes(app);
  const prefix = config.MEMPOOL.API_URL_PREFIX;

  test.each([
    'mining/pool/foundryusa',
    'mining/pool/foundryusa/hashrate',
    'mining/pool/foundryusa/blocks',
    'mining/pool/foundryusa/blocks/870000',
  ])('%s answers 410 Gone with a one-day cache', async (route) => {
    const res = await request(await loopback(app)).get(prefix + route);
    expect(res.status).toBe(410);
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.text).toBe('Pool details are not available on this server.');
  });
});
