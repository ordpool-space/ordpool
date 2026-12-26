import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';

// Small limits, so a full class and a run-out wait are quick to reach.
jest.mock('../config', () => ({
  __esModule: true,
  default: {
    MEMPOOL: { NETWORK: 'mainnet', API_URL_PREFIX: '/api/v1/' },
    ESPLORA_PROXY: {
      ...jest.requireActual('../api/_ordpool/esplora-proxy-defaults').ESPLORA_PROXY_DEFAULTS,
      TX_CONCURRENCY: 2, TX_PER_CLIENT: 1, TX_MAX_WAIT_MS: 150,
      BLOCK_CONCURRENCY: 2, BLOCK_PER_CLIENT: 1, BLOCK_MAX_WAIT_MS: 150,
      BROADCAST_CONCURRENCY: 2, BROADCAST_PER_CLIENT: 1, BROADCAST_MAX_WAIT_MS: 150,
      STATS_LOG_INTERVAL_MS: 0,
    },
  },
}));
jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() } }));
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: { $getRawTransaction: jest.fn() } }));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: jest.fn(() => ({})) } }));
jest.mock('../api/_ordpool/esplora-fetch', () => ({ __esModule: true, esploraFetch: jest.fn() }));
jest.mock('../database', () => ({ __esModule: true, default: { query: jest.fn() } }));

import {
  esploraClientContext, EsploraBusyError, coreVisitorSlot, esploraVisitorSlot, lookupTrackedTx, sharedEsploraLimiter,
} from '../api/_ordpool/esplora-proxy-limits';
import { $fetchTxByTxid } from '../api/explorer/_ordpool/ordpool-tx-fetch.helper';
import { electrsTxFetcher } from '../api/_ordpool/ordpool-broadcast-log';
import { RbitcoinReadiness, setEsploraReadiness } from '../api/_ordpool/rbitcoin-readiness';
import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import { esploraFetch } from '../api/_ordpool/esplora-fetch';

const T = 'ab'.repeat(32);
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await tick();
  }
}
function listen(server: http.Server): Promise<string> {
  // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}
function get(url: string, ip: string): Promise<{ status: number, body: string, retryAfter?: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { 'cf-connecting-ip': ip } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), retryAfter: res.headers['retry-after'] as string | undefined }));
    }).on('error', reject);
  });
}

/** Holds `n` slots of `cls` for `client` until the returned function runs. */
async function occupy(cls: 'tx' | 'block' | 'broadcast', client: string): Promise<() => void> {
  const release = await sharedEsploraLimiter().acquire(cls, client).granted;
  if (!release) { throw new Error('could not occupy'); }
  return release;
}

describe('esploraVisitorSlot on a route', () => {
  test('the handler runs holding a block slot; past its share a visitor waits and gets 503, another visitor is served', async () => {
    const held: Array<() => void> = [];
    const app = express();
    app.get('/b/:n', esploraVisitorSlot('block'), (req, res) => { held.push(() => res.send(`ok ${req.params.n}`)); });
    const server = http.createServer(app);
    const url = await listen(server);
    try {
      const a1 = get(`${url}/b/1`, '203.0.113.1');
      await until(() => held.length === 1, 'a1 in its handler');
      const a2 = get(`${url}/b/2`, '203.0.113.1');
      const b1 = get(`${url}/b/3`, '198.51.100.9');
      await until(() => held.length === 2, 'b1 in its handler');
      expect(sharedEsploraLimiter().waiting('block')).toBe(1);
      const refused = await a2;
      expect([refused.status, refused.body, refused.retryAfter]).toEqual([503, 'busy, retry shortly', '5']);
      held.forEach((h) => h());
      expect([(await a1).body, (await b1).body]).toEqual(['ok 1', 'ok 3']);
      await until(() => sharedEsploraLimiter().active('block') === 0, 'slots freed');
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });
});

describe('coreVisitorSlot on a route', () => {
  test('shares the slots of its class, and is served while Esplora is not ready', async () => {
    const app = express();
    app.get('/core', coreVisitorSlot('tx'), (_req, res) => { res.send(`core ${sharedEsploraLimiter().active('tx')}`); });
    app.get('/esplora', esploraVisitorSlot('tx'), (_req, res) => { res.send('esplora'); });
    const server = http.createServer(app);
    const url = await listen(server);
    // A gate that has had no answer yet is closed.
    setEsploraReadiness(new RbitcoinReadiness('http://127.0.0.1:9/readyz', jest.fn()));
    try {
      expect((await get(`${url}/esplora`, '203.0.113.1')).status).toBe(503);
      expect(await get(`${url}/core`, '203.0.113.1')).toMatchObject({ status: 200, body: 'core 1' });
      await until(() => sharedEsploraLimiter().active('tx') === 0, 'the slot is free');
      const release = await occupy('tx', '203.0.113.1');
      try {
        expect(await get(`${url}/core`, '203.0.113.1')).toEqual({ status: 503, body: 'busy, retry shortly', retryAfter: '5' });
      } finally { release(); }
    } finally {
      setEsploraReadiness(null);
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });
});

describe('content routes: only a transaction outside the mempool takes a tx slot', () => {
  beforeEach(() => (bitcoinApi.$getRawTransaction as jest.Mock).mockReset().mockResolvedValue({ txid: T }));

  /** Run `fn` as the request of visitor `ip` (the content routes' context). */
  function asVisitor<R>(ip: string, fn: () => Promise<R>): Promise<R> {
    return new Promise((resolve, reject) => {
      esploraClientContext({ headers: { 'cf-connecting-ip': ip }, socket: {} } as any, {} as any, () => { fn().then(resolve, reject); });
    });
  }

  test('a visitor over its share waits and gets EsploraBusyError, another visitor is served; the backend itself never takes a slot', async () => {
    const release = await occupy('tx', '203.0.113.7');
    try {
      await expect(asVisitor('203.0.113.7', () => $fetchTxByTxid(T))).rejects.toBeInstanceOf(EsploraBusyError);
      expect(bitcoinApi.$getRawTransaction).not.toHaveBeenCalled();
      await expect(asVisitor('198.51.100.1', () => $fetchTxByTxid(T))).resolves.toEqual({ txid: T });
      // The class full (both slots held): a slot request would end in
      // EsploraBusyError after the wait; the backend's own read resolves.
      const second = await occupy('tx', '198.51.100.2');
      try {
        await expect($fetchTxByTxid(T)).resolves.toEqual({ txid: T });
        expect(sharedEsploraLimiter().active('tx')).toBe(2);
      } finally { second(); }
    } finally { release(); }
  });
});

describe('track-tx and the broadcast log', () => {
  test('track-tx of one connection holds a tx slot for its visitor', async () => {
    const release = await occupy('tx', 'ws-visitor');
    try {
      const lookup = jest.fn().mockResolvedValue('tx');
      await expect(lookupTrackedTx('ws-visitor', lookup)).rejects.toBeInstanceOf(EsploraBusyError);
      expect(lookup).not.toHaveBeenCalled();
      await expect(lookupTrackedTx('other-visitor', lookup)).resolves.toBe('tx');
    } finally { release(); }
  });

  test('the broadcast log reads one transaction at a time in class broadcast', async () => {
    (esploraFetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ txid: T }) });
    const fetchTx = electrsTxFetcher('http://127.0.0.1:3000');
    const release = await occupy('broadcast', 'broadcast-log');
    try {
      await expect(fetchTx(T)).rejects.toBeInstanceOf(EsploraBusyError);
      expect(esploraFetch).not.toHaveBeenCalled();
    } finally { release(); }
    await expect(fetchTx(T)).resolves.toEqual({ txid: T });
    expect((esploraFetch as jest.Mock).mock.calls).toEqual([[`http://127.0.0.1:3000/tx/${T}`]]);
  });
});
