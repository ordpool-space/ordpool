import express, { Express } from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { corsDecision, isAllowedOrigin, isEdgeCachedPath, isPublicInscriptionPath, ordpoolCors, varyWith } from '../ordpool-cors-middleware';
import { createElectrsProxyMiddleware } from '../electrs-proxy-middleware';
import { ordpoolCachePolicy } from '../ordpool-cache-policy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({
  __esModule: true,
  attachIsOtsCommit: jest.fn(<T>(tx: T): T => tx),
}));

function listen(handler: http.RequestListener | Express): Promise<{ server: http.Server, url: string }> {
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

function request(url: string, opts: http.RequestOptions = {}): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, opts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * The middleware chain index.ts mounts, in its order, in front of a fake
 * electrs that answers like electrs started with `--cors '*'` (its own
 * `Access-Control-Allow-Origin: *` plus a `Vary`), and a fake handler for a
 * backend route and for /content.
 */
async function startChain(): Promise<{ url: string, stop: () => Promise<void> }> {
  const electrs = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'vary': 'Accept-Encoding' });
    res.end('{"electrs":true}');
  });
  const app = express();
  app.use(ordpoolCors);
  app.use(ordpoolCachePolicy);
  app.use('/api', createElectrsProxyMiddleware(electrs.url));
  app.get('/api/v1/backend-route', (_req, res) => {
    // A handler that sets its own wildcard must not win either.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ backend: true });
  });
  app.get('/api/v1/vary-route', (_req, res) => {
    // A Vary set before writeHead and another passed to writeHead both survive.
    res.setHeader('Vary', 'Accept');
    res.writeHead(200, { 'content-type': 'text/plain', 'vary': 'Accept-Encoding' });
    res.end('ok');
  });
  app.get('/api/v1/fees/recommended', (_req, res) => { res.json({ fastestFee: 1 }); });
  app.get('/content/:id', (_req, res) => { res.type('text/html').send('<html></html>'); });
  const backend = await listen(app);
  return {
    url: backend.url,
    stop: async () => { await close(backend.server); await close(electrs.server); },
  };
}

describe('origin allowlist', () => {
  test('exactly the three production sites and local dev servers on any port', () => {
    expect(isAllowedOrigin('https://ordpool.space')).toBe(true);
    expect(isAllowedOrigin('https://cat21.space')).toBe(true);
    expect(isAllowedOrigin('https://cubes.haushoppe.art')).toBe(true);
    expect(isAllowedOrigin('http://localhost:4200')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:4221')).toBe(true);

    expect(isAllowedOrigin('null')).toBe(false);
    expect(isAllowedOrigin('https://evil.example')).toBe(false);
    expect(isAllowedOrigin('http://ordpool.space')).toBe(false);
    expect(isAllowedOrigin('https://www.ordpool.space')).toBe(false);
    expect(isAllowedOrigin('https://ordpool.space.evil.example')).toBe(false);
    expect(isAllowedOrigin('https://ordpool-frontend.pages.dev')).toBe(false);
    expect(isAllowedOrigin('http://localhost')).toBe(false);
    expect(isAllowedOrigin('http://localhost:4200.evil.example')).toBe(false);
    expect(isAllowedOrigin('https://localhost:4200')).toBe(false);
  });

  test('inscription bytes, previews, their assets and recursion keep the wildcard', () => {
    for (const p of ['/content/abci0', '/preview/abci0', '/stamp-content/ab', '/atomical-content/ab',
      '/resources/inscription-assets/preview-text.css', '/r/blockheight', '/r/sat/1/at/-1',
      '/blockheight', '/blocktime', '/blockhash', '/blockhash/800000']) {
      expect(isPublicInscriptionPath(p)).toBe(true);
      expect(corsDecision(p, 'null')).toEqual({ allowOrigin: '*', perOrigin: false });
    }
    for (const p of ['/api/v1/blocks', '/api/tx', '/contents', '/blockheights', '/api/v1/ordpool/bitmap/1']) {
      expect(isPublicInscriptionPath(p)).toBe(false);
    }
  });

  // Mirrors cloudflare/rules/api-ordpool-space-cache.json (workspace repo):
  // every path that rule caches keeps the wildcard, nothing else does.
  test('the edge-cached paths are exactly the Cache Rule paths', () => {
    const h = '0'.repeat(64);
    for (const p of [`/api/v1/block/${h}`, `/api/block/${h}`, `/api/block/${h}/txids`, '/api/v1/mining/pools/1m',
      '/api/v1/statistics/2h', '/api/v1/difficulty-adjustment', '/api/v1/blocks/tip/height', '/api/v1/fees/recommended',
      `/content/${h}i0`, `/preview/${h}i0`, `/stamp-content/${h}`, `/atomical-content/${h}`, '/api/v1/ordpool/statistics/mints/24h/hour',
      `/api/tx/${h}`, `/api/tx/${h}/hex`, `/api/tx/${h}/outspend/0`]) {
      expect(isEdgeCachedPath(p)).toBe(true);
      expect(corsDecision(p, 'https://evil.example')).toEqual({ allowOrigin: '*', perOrigin: false });
    }
    for (const p of ['/api/v1/blocks', '/api/blocks/tip/height', '/api/tx', '/api/txs/package', '/api/address/bc1q',
      '/api/v1/fees/mempool-blocks', '/api/v1/difficulty-adjustment/x',
      '/contents/x', '/api/content/x', '/previews/x', '/resources/inscription-assets/a.css', '/r/blockheight',
      '/api/v1/ordpool/bitmap/840000', '/api/v1/ordpool/ots/calendars', '/api/txs/outspends', '/api/txs/package', '/api/tx']) {
      expect(isEdgeCachedPath(p)).toBe(false);
    }
  });

  test('varyWith merges tokens once, case-insensitively', () => {
    expect(varyWith(undefined, 'Origin')).toBe('Origin');
    expect(varyWith('Accept-Encoding', 'Origin')).toBe('Accept-Encoding, Origin');
    expect(varyWith('accept-encoding, origin', 'Origin')).toBe('accept-encoding, origin');
    expect(varyWith(['Accept', 'Accept-Encoding'], 'accept')).toBe('Accept, Accept-Encoding');
  });
});

describe('CORS headers on the wire, through the index.ts chain', () => {
  let chain: { url: string, stop: () => Promise<void> };
  beforeAll(async () => { chain = await startChain(); });
  afterAll(async () => { await chain.stop(); });

  test('an allowed origin gets its own origin back, with Vary: Origin', async () => {
    for (const path of ['/api/address/bc1qx/utxo', '/api/v1/backend-route']) {
      const r = await request(`${chain.url}${path}`, { headers: { origin: 'https://cat21.space' } });
      expect(r.status).toBe(200);
      expect(r.headers['access-control-allow-origin']).toBe('https://cat21.space');
      expect(r.headers['vary']).toMatch(/\bOrigin\b/);
    }
  });

  test('a cross-origin page can read Retry-After (the address pager shows when to try again)', async () => {
    const r = await request(`${chain.url}/api/address/bc1qx/utxo`, { headers: { origin: 'https://ordpool.space' } });
    expect(r.headers['access-control-expose-headers']).toBe('X-Total-Count,X-Mempool-Auth,Retry-After');
  });

  test('electrs keeps its own Vary token next to Origin', async () => {
    const r = await request(`${chain.url}/api/address/bc1qx/utxo`, { headers: { origin: 'https://ordpool.space' } });
    expect(r.headers['vary']).toBe('Accept-Encoding, Origin');
  });

  test('a Vary set by a handler and one passed to writeHead are merged with Origin', async () => {
    const r = await request(`${chain.url}/api/v1/vary-route`, { headers: { origin: 'https://ordpool.space' } });
    expect(r.headers['vary']).toBe('Accept, Accept-Encoding, Origin');
  });

  test('a foreign origin gets no ACAO, even where electrs or a handler sends a wildcard, and no 403', async () => {
    for (const path of ['/api/address/bc1qx/utxo', '/api/v1/backend-route']) {
      const r = await request(`${chain.url}${path}`, { headers: { origin: 'https://evil.example' } });
      expect(r.status).toBe(200);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
      expect(r.headers['vary']).toMatch(/\bOrigin\b/);
    }
  });

  test('Origin: null on an API path gets no ACAO', async () => {
    const r = await request(`${chain.url}/api/address/bc1qx/utxo`, { headers: { origin: 'null' } });
    expect(r.status).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('a request without Origin is answered unchanged and carries no ACAO', async () => {
    const r = await request(`${chain.url}/api/address/bc1qx/utxo`);
    expect(r.status).toBe(200);
    expect(r.body).toBe('{"electrs":true}');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['vary']).toMatch(/\bOrigin\b/);
  });

  test('a preflight from a foreign origin is not granted', async () => {
    const r = await request(`${chain.url}/api/txs/package`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['access-control-allow-methods']).toBeUndefined();
    expect(r.headers['access-control-max-age']).toBeUndefined();
  });

  test('/content with a foreign origin and with null keeps the wildcard', async () => {
    for (const origin of ['https://evil.example', 'null']) {
      const r = await request(`${chain.url}/content/abci0`, { headers: { origin } });
      expect(r.status).toBe(200);
      expect(r.headers['access-control-allow-origin']).toBe('*');
    }
  });

  test('an edge-cached API path keeps the wildcard for every origin, so the cached copy fits all', async () => {
    for (const origin of ['https://ordpool.space', 'https://cat21.space', 'https://evil.example']) {
      const r = await request(`${chain.url}/api/v1/fees/recommended`, { headers: { origin } });
      expect(r.status).toBe(200);
      expect(r.headers['access-control-allow-origin']).toBe('*');
      expect(r.headers['cache-control']).toBe('public, max-age=5, s-maxage=15');
    }
  });
});
