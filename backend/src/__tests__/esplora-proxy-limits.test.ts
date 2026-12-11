import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { createElectrsProxyMiddleware, publicQuery } from '../electrs-proxy-middleware';
import { EsploraProxyLimiter, esploraRouteClass, ESPLORA_PROXY_CONCURRENCY } from '../api/_ordpool/esplora-proxy-limits';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: <T>(tx: T): T => tx }));

const T = 'ab'.repeat(32);

function listen(server: http.Server): Promise<string> {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}
function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((r) => server.close(() => r()));
}
function get(url: string): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    }).on('error', reject);
  });
}
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * An upstream that holds every request until `releaseAll()`, and records the
 * URL of each request and whether its connection closed before an answer.
 */
async function holdingUpstream() {
  const held: http.ServerResponse[] = [];
  const seen: string[] = [];
  const closedEarly: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url || '');
    res.on('close', () => { if (!res.writableFinished) { closedEarly.push(req.url || ''); } });
    held.push(res);
  });
  const url = await listen(server);
  return {
    server, url, seen, closedEarly,
    releaseAll: () => { for (const r of held.splice(0)) { r.writeHead(200, { 'content-type': 'application/json' }); r.end('[]'); } },
  };
}

async function proxyApp(upstreamUrl: string, limiter = new EsploraProxyLimiter(), timeoutMs = 15_000) {
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(upstreamUrl, () => undefined, null, limiter, timeoutMs));
  const server = http.createServer(app);
  return { server, url: await listen(server), limiter };
}

describe('limit is lowered to the route maximum', () => {
  test('100 on /txs and /txs/chain, 1000 on /txs/summary, smaller values unchanged', () => {
    expect(publicQuery('/address/a/txs?limit=101')).toBe('/address/a/txs?limit=100');
    expect(publicQuery(`/address/a/txs/chain/${T}?limit=9999&order=asc`)).toBe(`/address/a/txs/chain/${T}?limit=100&order=asc`);
    expect(publicQuery(`/scripthash/${T}/txs/chain?order=desc&limit=100`)).toBe(`/scripthash/${T}/txs/chain?order=desc&limit=100`);
    expect(publicQuery('/address/a/txs?limit=25')).toBe('/address/a/txs?limit=25');
    expect(publicQuery('/address/a/txs/summary?limit=1001')).toBe('/address/a/txs/summary?limit=1000');
    expect(publicQuery(`/address/a/txs/summary/${T}?limit=5000`)).toBe(`/address/a/txs/summary/${T}?limit=1000`);
    expect(publicQuery('/address/a/txs/summary?limit=1000')).toBe('/address/a/txs/summary?limit=1000');
    expect(publicQuery('/address/a/txs/summary?limit=150')).toBe('/address/a/txs/summary?limit=150');
  });
});

describe('/txs/outspends', () => {
  test('50 txids reach the upstream, 51 are 400 and do not', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url);
    try {
      const fifty = Array.from({ length: 50 }, () => T).join(',');
      const pending = get(`${proxy.url}/api/txs/outspends?txids=${fifty}`);
      await tick();
      up.releaseAll();
      expect((await pending).status).toBe(200);
      const r = await get(`${proxy.url}/api/txs/outspends?txids=${fifty},${T}`);
      expect([r.status, r.body]).toEqual([400, 'at most 50 txids']);
      expect(up.seen).toHaveLength(1);
    } finally { await close(proxy.server); await close(up.server); }
  });
});

describe('concurrency per route class', () => {
  test('the classes and their limits', () => {
    expect(ESPLORA_PROXY_CONCURRENCY).toEqual({ address: 8, tx: 32, block: 16, broadcast: 8 });
    expect(esploraRouteClass('GET', '/address/a/txs')).toBe('address');
    expect(esploraRouteClass('GET', '/address-prefix/bc1')).toBe('address');
    expect(esploraRouteClass('GET', `/scripthash/${T}/utxo`)).toBe('address');
    expect(esploraRouteClass('GET', `/block/${T}`)).toBe('block');
    expect(esploraRouteClass('GET', '/block-height/1')).toBe('block');
    expect(esploraRouteClass('GET', `/tx/${T}`)).toBe('tx');
    expect(esploraRouteClass('GET', '/txs/outspends')).toBe('tx');
    expect(esploraRouteClass('POST', '/tx')).toBe('broadcast');
    expect(esploraRouteClass('POST', '/txs/package')).toBe('broadcast');
  });

  test('a full class answers 503 with Retry-After at once, other classes still pass, a finished request frees its slot', async () => {
    const up = await holdingUpstream();
    const limiter = new EsploraProxyLimiter({ address: 2, tx: 1, block: 1, broadcast: 1 });
    const proxy = await proxyApp(up.url, limiter);
    try {
      const a1 = get(`${proxy.url}/api/address/a1`);
      const a2 = get(`${proxy.url}/api/address/a2`);
      await tick();
      const refused = await get(`${proxy.url}/api/address/a3`);
      expect([refused.status, refused.body, refused.headers['retry-after']]).toEqual([503, 'busy, retry shortly', '5']);
      const tx = get(`${proxy.url}/api/tx/${T}`);
      await tick();
      expect(up.seen).toEqual(['/address/a1', '/address/a2', `/tx/${T}`]);

      up.releaseAll();
      expect([(await a1).status, (await a2).status, (await tx).status]).toEqual([200, 200, 200]);
      await tick();
      expect(limiter.count('address')).toBe(0);
      const again = get(`${proxy.url}/api/address/a4`);
      await tick();
      up.releaseAll();
      expect((await again).status).toBe(200);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('a release frees its slot once, however often it is called', () => {
    const limiter = new EsploraProxyLimiter({ address: 1, tx: 1, block: 1, broadcast: 1 });
    const release = limiter.acquire('tx');
    expect(limiter.acquire('tx')).toBeNull();
    release!(); // why: acquire on an empty class returned a release above
    release!();
    expect(limiter.count('tx')).toBe(0);
    expect(limiter.acquire('tx')).not.toBeNull();
    expect(limiter.acquire('tx')).toBeNull();
  });
});

describe('deadline and client abort', () => {
  test('an upstream past the deadline gives 504, its connection is closed and the slot freed', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url, new EsploraProxyLimiter(), 100);
    try {
      const started = Date.now();
      const r = await get(`${proxy.url}/api/block-height/1`);
      expect([r.status, r.body]).toEqual([504, 'upstream timeout']);
      expect(Date.now() - started).toBeLessThan(2000);
      await tick();
      expect(up.closedEarly).toEqual(['/block-height/1']);
      expect(proxy.limiter.count('block')).toBe(0);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('a client that goes away ends the upstream request and frees the slot', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url);
    try {
      const req = http.get(`${proxy.url}/api/address/gone`);
      req.on('error', () => undefined);
      await tick();
      expect(proxy.limiter.count('address')).toBe(1);
      req.destroy();
      await tick(100);
      expect(up.closedEarly).toEqual(['/address/gone']);
      expect(proxy.limiter.count('address')).toBe(0);
    } finally { await close(proxy.server); await close(up.server); }
  });
});
