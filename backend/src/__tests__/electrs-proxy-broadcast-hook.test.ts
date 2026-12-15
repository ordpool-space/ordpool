import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { broadcastEndpointOf, BroadcastObserver, createElectrsProxyMiddleware } from '../electrs-proxy-middleware';
import logger from '../logger';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({
  __esModule: true,
  attachIsOtsCommit: jest.fn(<T>(tx: T): T => tx),
}));

const TXID = 'c'.repeat(64);

function listen(handler: http.RequestListener): Promise<{ server: http.Server, url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function send(url: string, method: string, body: string, headers: http.OutgoingHttpHeaders = {}): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** An electrs that answers like electrs: the txid for /tx, a submitpackage result for /txs/package. */
async function fakeElectrs(): Promise<{ server: http.Server, url: string, seen: { method: string, url: string, acceptEncoding: string | undefined, body: string }[] }> {
  const seen: { method: string, url: string, acceptEncoding: string | undefined, body: string }[] = [];
  const e = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method || '', url: req.url || '', acceptEncoding: req.headers['accept-encoding'] as string | undefined, body: Buffer.concat(chunks).toString('utf8') });
      if (req.url === '/tx') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(TXID);
      } else if (req.url === '/txs/package' || req.url === '/txs/test') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ package_msg: 'success', 'tx-results': { w: { txid: TXID } } }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }
    });
  });
  return { ...e, seen };
}

async function withProxy(observer: BroadcastObserver, run: (url: string, electrs: Awaited<ReturnType<typeof fakeElectrs>>) => Promise<void>): Promise<void> {
  const electrs = await fakeElectrs();
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(electrs.url, observer));
  const proxy = await listen(app);
  try {
    await run(proxy.url, electrs);
  } finally {
    await close(proxy.server);
    await close(electrs.server);
  }
}

/** Resolves once the observer has been called `n` times, or rejects after a short wait. */
function observed(calls: unknown[][], n: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (calls.length >= n) { resolve(); return; }
      if (Date.now() - started > 2000) { reject(new Error(`observer called ${calls.length} times, expected ${n}`)); return; }
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe('the broadcast log hook in the electrs proxy', () => {
  test('broadcastEndpointOf: POST /tx and POST /txs/package only', () => {
    expect(broadcastEndpointOf('POST', '/tx')).toBe('tx');
    expect(broadcastEndpointOf('POST', '/txs/package')).toBe('package');
    expect(broadcastEndpointOf('POST', '/txs/test')).toBeNull();
    expect(broadcastEndpointOf('GET', '/tx')).toBeNull();
    expect(broadcastEndpointOf('POST', '/tx/abc')).toBeNull();
    expect(broadcastEndpointOf('POST', '/txs/package/x')).toBeNull();
  });

  test('POST /tx hands electrs\'s answer, status and the Origin to the observer, and the client gets the answer unchanged', async () => {
    const calls: unknown[][] = [];
    await withProxy((...args) => { calls.push(args); }, async (url, electrs) => {
      const r = await send(`${url}/api/tx`, 'POST', '0200', { origin: 'https://cat21.space', 'content-type': 'text/plain', 'accept-encoding': 'gzip' });
      expect(r).toEqual({ status: 200, body: TXID });
      await observed(calls, 1);
      expect(calls).toEqual([['tx', 'https://cat21.space', 200, TXID]]);
      // The raw transaction reached electrs, asked for uncompressed.
      expect(electrs.seen).toEqual([{ method: 'POST', url: '/tx', acceptEncoding: 'identity', body: '0200' }]);
    });
  });

  test('POST /txs/package hands over the submitpackage result', async () => {
    const calls: unknown[][] = [];
    await withProxy((...args) => { calls.push(args); }, async (url) => {
      const r = await send(`${url}/api/txs/package`, 'POST', '["00","11"]', { 'content-type': 'application/json' });
      expect(r.status).toBe(200);
      await observed(calls, 1);
      expect(calls[0][0]).toBe('package');
      expect(calls[0][1]).toBeUndefined();
      expect(JSON.parse(calls[0][3] as string)).toEqual({ package_msg: 'success', 'tx-results': { w: { txid: TXID } } });
    });
  });

  test('the dry run, reads and other methods are not handed over', async () => {
    const calls: unknown[][] = [];
    await withProxy((...args) => { calls.push(args); }, async (url, electrs) => {
      await send(`${url}/api/txs/test`, 'POST', '["00"]', { 'content-type': 'application/json' });
      await send(`${url}/api/tx/${TXID}/status`, 'GET', '');
      await send(`${url}/api/address/bc1q`, 'GET', '');
      // Give a stray observer call the time to happen.
      await new Promise((r) => setTimeout(r, 50));
      expect(calls).toEqual([]);
      // Their requests keep the client's encoding preference untouched.
      expect(electrs.seen.every((s) => s.acceptEncoding === undefined)).toBe(true);
    });
  });

  test('an observer that throws is logged; the client still gets the answer and the process keeps serving', async () => {
    let calls = 0;
    await withProxy(() => { calls++; throw new Error('observer broke'); }, async (url) => {
      const first = await send(`${url}/api/tx`, 'POST', '0200');
      expect(first).toEqual({ status: 200, body: TXID });
      const second = await send(`${url}/api/tx`, 'POST', '0200');
      expect(second).toEqual({ status: 200, body: TXID });
    });
    expect(calls).toBe(2);
    expect(logger.err).toHaveBeenCalledWith(expect.stringContaining('observer broke'));
  });

  test('the observer runs only once the response is complete', async () => {
    let finishedAtCall: boolean | undefined;
    const electrs = await fakeElectrs();
    const app = express();
    app.use('/api', (_req, res, next) => {
      const observer: BroadcastObserver = () => { finishedAtCall = res.writableFinished; };
      createElectrsProxyMiddleware(electrs.url, observer)(_req, res, next);
    });
    const proxy = await listen(app);
    try {
      await send(`${proxy.url}/api/tx`, 'POST', '0200');
      await new Promise((r) => setTimeout(r, 50));
      expect(finishedAtCall).toBe(true);
    } finally {
      await close(proxy.server);
      await close(electrs.server);
    }
  });
});
