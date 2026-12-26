import express from 'express';
import request from 'supertest';
import { loopback } from './loopback-test-utils';

// Which visitor routes take an Esplora slot, and of which class. The slot
// middleware is replaced by a recorder that answers at once, so no handler
// (and nothing behind it) runs; the behaviour of the real middleware is
// covered in esplora-visitor-slots.test.ts.
jest.mock('../api/_ordpool/esplora-proxy-limits', () => {
  const actual = jest.requireActual('../api/_ordpool/esplora-proxy-limits');
  return {
    ...actual,
    esploraVisitorSlot: (cls: string) => (_req: any, res: any) => res.status(299).send(`slot ${cls}`),
    coreVisitorSlot: (cls: string) => (_req: any, res: any) => res.status(299).send(`core slot ${cls}`),
    esploraClientContext: (_req: any, res: any) => res.status(299).send('visitor context'),
  };
});
jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));

import config from '../config';
import bitcoinRoutes from '../api/bitcoin/bitcoin.routes';
import ordpoolRoutes from '../api/explorer/_ordpool/ordpool.routes';

const H = '0'.repeat(64);
const T = 'ab'.repeat(32);
const app = express();
bitcoinRoutes.initRoutes(app);
ordpoolRoutes.initRoutes(app);
const v1 = config.MEMPOOL.API_URL_PREFIX;

async function answer(path: string, method: 'get' | 'post' = 'get'): Promise<string> {
  const r = await request(await loopback(app))[method](path);
  return r.status === 299 ? r.text : `handler ${r.status}`;
}

describe('visitor routes that call Esplora take a slot', () => {
  test.each([
    [`${v1}blocks`, 'slot block'],
    [`${v1}blocks/900000`, 'slot block'],
    [`${v1}block/${H}`, 'slot block'],
    [`${v1}block/${H}/summary`, 'slot block'],
    [`${v1}block/${H}/tx/${T}/summary`, 'slot block'],
    [`${v1}blocks-bulk/1`, 'slot block'],
    [`${v1}blocks-bulk/1/2`, 'slot block'],
    [`${v1}ordpool/bitmap/840000`, 'slot block'],
    [`/content/${T}i0`, 'visitor context'],
    [`/preview/${T}i0`, 'visitor context'],
    [`/stamp-content/${T}`, 'visitor context'],
    [`/atomical-content/${T}`, 'visitor context'],
  ])('%s: %s', async (path, expected) => {
    expect(await answer(path)).toBe(expected);
  });

  test.each([
    ['get', `${v1}validate-address/bc1q`, 'core slot tx'],
    ['post', `${v1}prevouts`, 'core slot tx'],
    ['post', `${v1}tx/push`, 'core slot broadcast'],
    ['post', `${v1}txs/package`, 'core slot broadcast'],
  ] as const)('%s %s asks bitcoind: %s', async (method, path, expected) => {
    expect(await answer(path, method)).toBe(expected);
  });

  test.each([
    `${v1}blocks/tip/height`,
    `${v1}block/${H}/audit-summary`,
    `${v1}fees/recommended`,
  ])('%s does not', async (path) => {
    expect(await answer(path)).toMatch(/^handler /);
  });
});
