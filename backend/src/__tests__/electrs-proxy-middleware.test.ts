import express, { Express } from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { ordpoolCors } from '../ordpool-cors-middleware';
import { applyImmutableBlockCacheHeader, createElectrsProxyMiddleware, TX_CACHE_CONTROL, isImmutableEsploraBlockPath, MAX_PROXIED_BODY_BYTES, PAGING_NEEDS_RBITCOIN, publicQuery } from '../electrs-proxy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));

// Mock the ordpool OTS flag module so we don't drag in the database / poller
// chain. The mock keeps a controllable set of "known OTS txids" that tests
// can mutate via `__setOtsTxids`. `attachIsOtsCommit` mirrors the real
// behaviour: writes `isOtsCommit = set.has(tx.txid)` and returns the tx.
const otsTxids = new Set<string>();
jest.mock('../api/ordpool-ots-flag', () => ({
  __esModule: true,
  attachIsOtsCommit: jest.fn(<T extends { txid: string; isOtsCommit?: boolean | null }>(tx: T): T => {
    tx.isOtsCommit = otsTxids.has(tx.txid);
    return tx;
  }),
}));

beforeEach(() => {
  otsTxids.clear();
});

type FakeHandler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

function startServer(app: Express): Promise<{ server: http.Server, url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function startFakeElectrs(handler: FakeHandler): Promise<{ server: http.Server, url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function fetchText(url: string, opts: http.RequestOptions = {}, body?: string): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, opts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('electrs-proxy-middleware', () => {
  test('passes /api/v1/* through to next() (upstream routing handles it)', async () => {
    const v1Spy = jest.fn((_req, res) => res.status(200).send('reached upstream'));
    const app = express();
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:1')); // unreachable port — must not be hit
    app.get('/api/v1/blocks/tip/height', v1Spy);
    app.use((_req, res) => res.status(404).send('fallthrough')); // catches anything past v1

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/v1/blocks/tip/height`);
      expect(r.status).toBe(200);
      expect(r.body).toBe('reached upstream');
      expect(v1Spy).toHaveBeenCalledTimes(1);
    } finally {
      await close(server);
    }
  });

  test('proxies /api/<electrs-path> to electrs, preserves status + body + querystring', async () => {
    let receivedPath: string | undefined;
    const electrs = await startFakeElectrs((req, res) => {
      receivedPath = req.url;
      res.writeHead(200, { 'content-type': 'application/json', 'x-electrs-marker': 'fake' });
      res.end('{"address":"bc1q...","balance":42}');
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/address/bc1q/txs?after_txid=${'ab'.repeat(32)}`);
      expect(r.status).toBe(200);
      expect(r.body).toBe('{"address":"bc1q...","balance":42}');
      expect(r.headers['x-electrs-marker']).toBe('fake');
      // electrs sees the path WITHOUT the leading /api (Express strips the mount path).
      expect(receivedPath).toBe(`/address/bc1q/txs?after_txid=${'ab'.repeat(32)}`);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('injects isOtsCommit=true on GET /tx/<txid> when the txid is in the OTS set', async () => {
    const TXID = 'a'.repeat(64);
    otsTxids.add(TXID);

    const electrs = await startFakeElectrs((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ txid: TXID, fee: 76, status: { confirmed: true } }));
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx/${TXID}`);
      expect(r.status).toBe(200);
      const body = JSON.parse(r.body);
      expect(body.isOtsCommit).toBe(true);
      expect(body.txid).toBe(TXID);
      expect(body.fee).toBe(76); // existing fields preserved
      // content-length must reflect the re-serialized body, not the original.
      expect(Number(r.headers['content-length'])).toBe(Buffer.byteLength(r.body));
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('injects isOtsCommit=false on GET /tx/<txid> when the txid is NOT in the OTS set', async () => {
    const TXID = 'b'.repeat(64);

    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ txid: TXID }));
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx/${TXID}`);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body)).toEqual({ txid: TXID, isOtsCommit: false });
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('does NOT touch GET /tx/<txid>/hex (different path, plain text body)', async () => {
    const TXID = 'c'.repeat(64);
    otsTxids.add(TXID);

    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('0200000001abcdef'); // raw hex blob, not JSON
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx/${TXID}/hex`);
      expect(r.status).toBe(200);
      expect(r.body).toBe('0200000001abcdef');
      expect(r.body).not.toContain('isOtsCommit');
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('passes through non-200 GET /tx/<txid> unchanged (no JSON parse attempt)', async () => {
    const TXID = 'd'.repeat(64);
    otsTxids.add(TXID);

    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Transaction not found.');
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx/${TXID}`);
      expect(r.status).toBe(404);
      expect(r.body).toBe('Transaction not found.');
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('falls back to passthrough when electrs body is not parseable JSON', async () => {
    const TXID = 'e'.repeat(64);
    otsTxids.add(TXID);

    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not json'); // malformed
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx/${TXID}`);
      expect(r.status).toBe(200);
      expect(r.body).toBe('{not json');
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('does NOT touch POST /tx (only GET tx-detail is intercepted)', async () => {
    let receivedMethod: string | undefined;
    const electrs = await startFakeElectrs((req, res) => {
      receivedMethod = req.method;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ txid: 'broadcast-result-txid' }));
    });

    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx`, { method: 'POST' }, '0200');
      expect(r.status).toBe(200);
      expect(receivedMethod).toBe('POST');
      // POSTed broadcasts come back without `isOtsCommit` injection.
      expect(JSON.parse(r.body)).toEqual({ txid: 'broadcast-result-txid' });
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('returns 502 when electrs is unreachable', async () => {
    const app = express();
    // 127.0.0.1:1 is reserved/closed — connection refused, immediate ECONNREFUSED.
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:1'));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/address/bc1qdoesntmatter`);
      expect(r.status).toBe(502);
      expect(r.body).toBe('electrs proxy error');
    } finally {
      await close(server);
    }
  });
});

// A browser CORS preflight (OPTIONS) to a cross-origin non-simple request must
// be answered by THIS process, with a 2xx and the Access-Control-* headers.
// electrs has no OPTIONS route and 404s it; a failed preflight makes the browser
// suppress the real request. The inscribe package broadcast posts
// `application/json` to /txs/test + /txs/package, which the browser preflights;
// the raw-hex `text/plain` tx POST (mint) is CORS-simple and is never preflighted.
// The faithful chain is the global CORS-header middleware (as in index.ts) ahead
// of the proxy; a request method of OPTIONS must stop at the proxy, never reach
// electrs.
describe('CORS preflight (OPTIONS) termination', () => {
  // The CORS middleware index.ts mounts ahead of the proxy, so the preflight
  // response under test carries the headers it does in prod.
  const corsHeaders = ordpoolCors;

  // A fake electrs that records the method+url of everything it receives, so a
  // test can prove the OPTIONS never got forwarded. It answers 200 to every
  // method (more permissive than real electrs, which 404s OPTIONS): the proof is
  // that electrs is NEVER REACHED, which holds regardless of how it would answer.
  async function recordingElectrs(): Promise<{ server: http.Server, url: string, seen: { method: string, url: string }[] }> {
    const seen: { method: string, url: string }[] = [];
    const e = await startFakeElectrs((req, res) => {
      seen.push({ method: req.method || '', url: req.url || '' });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('electrs');
    });
    return { ...e, seen };
  }

  test('OPTIONS /api/txs/package | /txs/test | /tx answers 204 with CORS headers and never reaches electrs', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use(corsHeaders);
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      for (const path of ['/api/txs/package', '/api/txs/test', '/api/tx']) {
        const r = await fetchText(`${url}${path}`, { method: 'OPTIONS', headers: { origin: 'https://ordpool.space' } });
        expect(r.status).toBe(204);
        // The preflight response carries the headers the browser checks.
        expect(r.headers['access-control-allow-origin']).toBe('https://ordpool.space');
        expect(r.headers['access-control-allow-methods']).toContain('POST');
        expect(r.headers['access-control-allow-headers']).toContain('Content-Type');
        expect(r.headers['access-control-max-age']).toBe('86400');
      }
      // The preflight was terminated at the proxy: electrs saw none of them.
      expect(electrs.seen).toEqual([]);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('the actual POST /api/tx still proxies to electrs (only the preflight is short-circuited)', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use(corsHeaders);
    app.use('/api', createElectrsProxyMiddleware(electrs.url));

    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/tx`, { method: 'POST' }, '0200');
      expect(r.status).toBe(200);
      expect(electrs.seen).toEqual([{ method: 'POST', url: '/tx' }]);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

describe('immutable esplora block cache', () => {
  test('isImmutableEsploraBlockPath — block-by-hash yes, /status + /blocks list no', () => {
    const h = '0'.repeat(64);
    expect(isImmutableEsploraBlockPath(`/block/${h}`)).toBe(true);
    expect(isImmutableEsploraBlockPath(`/block/${h}/txids`)).toBe(true);
    expect(isImmutableEsploraBlockPath(`/block/${h}/txs/25`)).toBe(true);
    expect(isImmutableEsploraBlockPath(`/block/${h}/header`)).toBe(true);
    // reorg-mutable + the changing list + unrelated paths must NOT be immutable
    expect(isImmutableEsploraBlockPath(`/block/${h}/status`)).toBe(false);
    expect(isImmutableEsploraBlockPath('/blocks/tip/height')).toBe(false);
    expect(isImmutableEsploraBlockPath('/block-height/800000')).toBe(false);
    expect(isImmutableEsploraBlockPath('/address/bc1qxyz')).toBe(false);
  });

  test('applyImmutableBlockCacheHeader overwrites electrs Cache-Control on a 2xx block, drops Expires', () => {
    const res = { statusCode: 200, headers: { 'cache-control': 'public, max-age=10', 'expires': 'someday' } } as unknown as http.IncomingMessage;
    applyImmutableBlockCacheHeader('/block/' + '0'.repeat(64), res);
    expect(res.headers['cache-control']).toBe('public, max-age=86400, s-maxage=2592000');
    expect(res.headers['expires']).toBeUndefined();
  });

  test('applyImmutableBlockCacheHeader leaves a 404 (block-not-found) untouched', () => {
    const res = { statusCode: 404, headers: { 'cache-control': 'public, max-age=10' } } as unknown as http.IncomingMessage;
    applyImmutableBlockCacheHeader('/block/' + '0'.repeat(64), res);
    expect(res.headers['cache-control']).toBe('public, max-age=10');
  });

  test('end-to-end: proxy overwrites electrs Cache-Control to 30d for /api/block/<hash>', async () => {
    const h = '0'.repeat(64);
    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=10', 'expires': 'someday' });
      res.end(JSON.stringify({ id: h, height: 800000 }));
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/block/${h}`);
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toBe('public, max-age=86400, s-maxage=2592000');
      expect(r.headers['expires']).toBeUndefined();
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('end-to-end: proxy does NOT overwrite Cache-Control for /api/block-height/<h> (reorg-mutable)', async () => {
    const h = '0'.repeat(64);
    const electrs = await startFakeElectrs((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=10' });
      res.end(JSON.stringify({ in_best_chain: true, height: 800000 }));
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/block-height/800000`);
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toBe('public, max-age=10'); // electrs's own, preserved
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

// The access rules upstream's nginx applies in front of the backend/electrs
// split (production/nginx/location-api.conf, http-basic.conf).
describe('upstream nginx access rules', () => {
  type Seen = { url: string, bytes: number };

  // A fake electrs that records every request it receives with its body size,
  // so a test can assert exactly which requests got through.
  async function recordingElectrs(): Promise<{ server: http.Server, url: string, seen: Seen[] }> {
    const seen: Seen[] = [];
    const e = await startFakeElectrs((req, res) => {
      let bytes = 0;
      req.on('data', (c: Buffer) => { bytes += c.length; });
      req.on('end', () => {
        seen.push({ url: req.url || '', bytes });
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('electrs');
      });
    });
    return { ...e, seen };
  }

  function send(url: string, method: string, body: Buffer, chunked: boolean): Promise<number> {
    return new Promise((resolve, reject) => {
      const headers: http.OutgoingHttpHeaders = chunked
        ? { 'transfer-encoding': 'chunked' }
        : { 'content-length': String(body.length) };
      const req = http.request(url, { method, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      });
      // The proxy may answer 413 and close before the whole body is written.
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET') { reject(err); }
      });
      if (chunked) {
        const step = 1024 * 1024;
        for (let i = 0; i < body.length; i += step) { req.write(body.subarray(i, i + step)); }
        req.end();
      } else {
        req.end(body);
      }
    });
  }

  test('403 for electrs /internal and backend /v1/internal, case-insensitively, and nothing reaches either', async () => {
    const electrs = await recordingElectrs();
    const v1Hits: string[] = [];
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));
    app.get('/api/v1/internal/blocks/definition/current', (req, res) => { v1Hits.push(req.originalUrl); res.send('backend'); });
    app.get('/api/v1/blocks/tip/height', (req, res) => { v1Hits.push(req.originalUrl); res.send('backend'); });

    const { server, url } = await startServer(app);
    try {
      expect((await fetchText(`${url}/api/internal/mempool/txs`)).status).toBe(403);
      expect((await fetchText(`${url}/api/internal`)).status).toBe(403);
      expect((await fetchText(`${url}/api/INTERNAL/mempool/txs/all`)).status).toBe(403);
      expect((await fetchText(`${url}/api/v1/internal/blocks/definition/current`)).status).toBe(403);
      expect((await fetchText(`${url}/API/V1/Internal/blocks/definition/current`)).status).toBe(403);
      // Allowed neighbours, to prove the block is not a blanket one.
      expect((await fetchText(`${url}/api/block-height/1`)).status).toBe(200);
      expect((await fetchText(`${url}/api/v1/blocks/tip/height`)).status).toBe(200);

      expect(electrs.seen.map(s => s.url)).toEqual(['/block-height/1']);
      expect(v1Hits).toEqual(['/api/v1/blocks/tip/height']);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('publicQuery keeps after_txid, txids and maxfeerate byte-identical and drops every other key, also percent-encoded', () => {
    expect(publicQuery('/address/bc1q/txs?max_txs=100000000&after_txid=ab')).toBe('/address/bc1q/txs?after_txid=ab');
    expect(publicQuery('/address/bc1q/txs?max_txs=100000000')).toBe('/address/bc1q/txs');
    expect(publicQuery('/address/bc1q/txs?max%5Ftxs=9&after_txid=ab')).toBe('/address/bc1q/txs?after_txid=ab');
    expect(publicQuery('/address/bc1q/txs?asof=5')).toBe('/address/bc1q/txs');
    expect(publicQuery('/txs/outspends?txids=a%2Cb')).toBe('/txs/outspends?txids=a%2Cb');
    expect(publicQuery('/txs/test?maxfeerate=0.1')).toBe('/txs/test?maxfeerate=0.1');
    expect(publicQuery('/block-height/1')).toBe('/block-height/1');
  });

  test('publicQuery keeps one well-formed limit and order and drops a malformed or repeated one', () => {
    const p = '/address/bc1q/txs/chain';
    // kept byte-identical
    expect(publicQuery(`${p}?limit=100&order=asc`)).toBe(`${p}?limit=100&order=asc`);
    expect(publicQuery(`${p}?order=desc`)).toBe(`${p}?order=desc`);
    expect(publicQuery(`/address/bc1q/txs?limit=1&after_txid=ab`)).toBe(`/address/bc1q/txs?limit=1&after_txid=ab`);
    expect(publicQuery(`${p}?limit=99`)).toBe(`${p}?limit=99`);
    // limit: digits only, at most four
    expect(publicQuery(`${p}?limit=10000&order=asc`)).toBe(`${p}?order=asc`);
    expect(publicQuery(`${p}?limit=-1`)).toBe(p);
    expect(publicQuery(`${p}?limit=1e3`)).toBe(p);
    expect(publicQuery(`${p}?limit=%2050`)).toBe(p);
    expect(publicQuery(`${p}?limit=`)).toBe(p);
    expect(publicQuery(`${p}?limit=50%26asof%3D5`)).toBe(p);
    // order: exactly asc or desc
    expect(publicQuery(`${p}?order=ASC&limit=50`)).toBe(`${p}?limit=50`);
    expect(publicQuery(`${p}?order=ascending`)).toBe(p);
    expect(publicQuery(`${p}?order=asc%0A`)).toBe(p);
    // repeated: dropped entirely, the server never picks between two values
    expect(publicQuery(`${p}?limit=50&limit=60`)).toBe(p);
    expect(publicQuery(`${p}?order=asc&order=desc&limit=50`)).toBe(`${p}?limit=50`);
    // foreign keys still fall out next to the new ones
    expect(publicQuery(`${p}?limit=50&max_txs=9&asof=5&order=asc`)).toBe(`${p}?limit=50&order=asc`);
  });

  test('publicQuery keeps one well-formed offset and drops a malformed or repeated one', () => {
    const p = '/address/bc1q/txs/chain';
    // kept byte-identical; rbitcoin checks the range itself (400 outside)
    expect(publicQuery(`${p}?order=desc&limit=25&offset=50`)).toBe(`${p}?order=desc&limit=25&offset=50`);
    expect(publicQuery(`${p}?offset=0`)).toBe(`${p}?offset=0`);
    expect(publicQuery(`${p}?offset=999999999`)).toBe(`${p}?offset=999999999`);
    // offset: digits only, at most nine
    expect(publicQuery(`${p}?offset=1000000000&limit=25`)).toBe(`${p}?limit=25`);
    expect(publicQuery(`${p}?offset=-25`)).toBe(p);
    expect(publicQuery(`${p}?offset=2e3`)).toBe(p);
    expect(publicQuery(`${p}?offset=25%26asof%3D5`)).toBe(p);
    expect(publicQuery(`${p}?offset=`)).toBe(p);
    expect(publicQuery(`${p}?offset=25&offset=50&limit=25`)).toBe(`${p}?limit=25`);
  });

  test('the rbitcoin socket receives limit, order and offset on the paged history routes and nothing else', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paging-'));
    const socketPath = path.join(dir, 'esplora.sock');
    const seen: string[] = [];
    const rbitcoin = http.createServer((req, res) => { seen.push(req.url || ''); res.writeHead(200); res.end('[]'); });
    await new Promise<void>((r) => rbitcoin.listen(socketPath, () => r()));
    const app = express();
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:9', () => undefined, socketPath));
    const { server, url } = await startServer(app);
    const T = 'cd'.repeat(32);
    try {
      expect((await fetchText(`${url}/api/address/bc1q/txs/chain/${T}?order=asc&limit=100&max_txs=9`)).status).toBe(200);
      expect((await fetchText(`${url}/api/scripthash/${T}/txs/summary/${T}?limit=9999&order=sideways`)).status).toBe(200);
      expect((await fetchText(`${url}/api/address/bc1q/txs/chain?order=desc&limit=25&offset=50&max_txs=9`)).status).toBe(200);
      expect(seen).toEqual([
        `/address/bc1q/txs/chain/${T}?order=asc&limit=100`,
        `/scripthash/${T}/txs/summary/${T}?limit=5000`,
        '/address/bc1q/txs/chain?order=desc&limit=25&offset=50',
      ]);
    } finally {
      await close(server);
      await close(rbitcoin);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the rbitcoin socket answers the tip height as a bare number', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tip-'));
    const socketPath = path.join(dir, 'esplora.sock');
    const seen: string[] = [];
    const rbitcoin = http.createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('981276'); });
    await new Promise<void>((r) => rbitcoin.listen(socketPath, () => r()));
    const app = express();
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:9', () => undefined, socketPath));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/blocks/tip/height?asof=1`);
      expect([r.status, r.body, r.headers['cache-control']]).toEqual([200, '981276', 'public, max-age=5, s-maxage=5']);
      expect(seen).toEqual(['GET /blocks/tip/height']);
    } finally {
      await close(server);
      await close(rbitcoin);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // electrs reads only after_txid and max_txs on the history routes
  // (ordpool-electrs 28118ac, src/rest.rs:939-946 and the /txs/chain arm).
  test('with electrs as the upstream a paged request is 501 and never reaches it; a cursor alone or a malformed value still passes', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    const T = 'cd'.repeat(32);
    try {
      for (const q of ['?order=asc', '?limit=50', `?order=desc&limit=25`, '?offset=25']) {
        const r = await fetchText(`${url}/api/address/bc1q/txs/chain/${T}${q}`);
        expect([r.status, r.body, r.headers['content-type']]).toEqual([501, PAGING_NEEDS_RBITCOIN, 'text/plain; charset=utf-8']);
      }
      expect((await fetchText(`${url}/api/scripthash/${T}/txs?order=asc`)).status).toBe(501);
      expect(electrs.seen).toEqual([]);

      expect((await fetchText(`${url}/api/address/bc1q/txs/chain/${T}`)).status).toBe(200);
      expect((await fetchText(`${url}/api/address/bc1q/txs?order=ASC&limit=99999`)).status).toBe(200);
      expect(electrs.seen.map(s => s.url)).toEqual([`/address/bc1q/txs/chain/${T}`, '/address/bc1q/txs']);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  // electrs answers /txs/summary with up to --rest-default-max-address-summary-txs
  // rows (5000, ordpool-electrs src/config.rs) and ignores `limit`, so
  // limit=5000 there asks for what electrs answers anyway.
  test('with electrs as the upstream the summary at limit 5000 (or above) reaches it without limit; a smaller limit is 501', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    const T = 'cd'.repeat(32);
    try {
      expect((await fetchText(`${url}/api/address/bc1q/txs/summary?limit=5000`)).status).toBe(200);
      expect((await fetchText(`${url}/api/scripthash/${T}/txs/summary/${T}?limit=9999`)).status).toBe(200);
      expect((await fetchText(`${url}/api/address/bc1q/txs/summary?after_txid=${T}&limit=5000`)).status).toBe(200);
      expect(electrs.seen.map(s => s.url)).toEqual([
        '/address/bc1q/txs/summary',
        `/scripthash/${T}/txs/summary/${T}`,
        `/address/bc1q/txs/summary/${T}`,
      ]);
      for (const q of ['?limit=25', '?limit=4999', '?limit=5000&order=asc', '?limit=5000&offset=25', '?limit=5000&after_txid=ab', '?after_txid=']) {
        const r = await fetchText(`${url}/api/address/bc1q/txs/summary${q}`);
        expect([r.status, r.body]).toEqual([501, PAGING_NEEDS_RBITCOIN]);
      }
      expect((await fetchText(`${url}/api/address/bc1q/txs/chain?limit=5000`)).status).toBe(501);
      expect(electrs.seen).toHaveLength(3);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('electrs receives the history request without max_txs', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));
    const { server, url } = await startServer(app);
    try {
      expect((await fetchText(`${url}/api/address/bc1q/txs?max_txs=100000000&after_txid=ab`)).status).toBe(200);
      expect(electrs.seen.map(s => s.url)).toEqual(['/address/bc1q/txs?after_txid=ab']);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });

  test('a body of exactly the limit is forwarded whole; one byte more is 413 whether declared or chunked', async () => {
    const electrs = await recordingElectrs();
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url));
    const { server, url } = await startServer(app);
    try {
      const atLimit = Buffer.alloc(MAX_PROXIED_BODY_BYTES, 0x61);
      const overLimit = Buffer.alloc(MAX_PROXIED_BODY_BYTES + 1, 0x61);

      expect(await send(`${url}/api/tx`, 'POST', atLimit, false)).toBe(200);
      expect(await send(`${url}/api/tx`, 'POST', overLimit, false)).toBe(413);
      expect(await send(`${url}/api/tx`, 'POST', overLimit, true)).toBe(413);
      expect(await send(`${url}/api/tx`, 'POST', atLimit, true)).toBe(200);

      // Only the two at-limit bodies arrived, each complete.
      expect(electrs.seen).toEqual([
        { url: '/tx', bytes: MAX_PROXIED_BODY_BYTES },
        { url: '/tx', bytes: MAX_PROXIED_BODY_BYTES },
      ]);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

// rbitcoin's Esplora keys a per-client join cache on `x-rbitcoin-client`; a
// visitor must not be able to choose that key through the public proxy.
describe('client headers sent on to Esplora', () => {
  test('drops x-rbitcoin-client and forwards the other client headers', async () => {
    let received: http.IncomingHttpHeaders | undefined;
    const electrs = await startFakeElectrs((req, res) => {
      received = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/address/bc1q/txs`, {
        headers: { 'x-rbitcoin-client': 'attacker-chosen-id', 'x-visitor-marker': 'kept' },
      });
      expect(r.status).toBe(200);
      expect(received?.['x-visitor-marker']).toBe('kept');
      expect(received?.['x-rbitcoin-client']).toBeUndefined();
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

// Only the Esplora routes our own apps call are public. Each allowed sample
// below names a real call site; the refused ones are Esplora routes no app of
// ours uses, and they must never reach the server behind the proxy.
describe('public Esplora route allowlist', () => {
  const T = 'ab'.repeat(32);
  const allowed: Array<[string, string]> = [
    ['GET', `/tx/${T}`],                       // ordpool-fe electrs-api.service getTransaction$
    ['GET', `/tx/${T}/hex`],                   // ordpool-sdk Cat21Service.getUtxos
    ['GET', `/tx/${T}/status`],                // ordpool-fe api.service getTransactionStatus$
    ['GET', `/tx/${T}/outspend/3`],            // cat21-indexer backend electrs-client
    ['GET', `/txs/outspends?txids=${T}`],      // ordpool-fe cachedGetOutspends$
    ['POST', '/tx'],                           // push-tx, SDK postTransaction
    ['POST', '/txs/test'],                     // SDK inscribe transport testPackage
    ['POST', '/txs/package'],                  // SDK inscribe transport submitPackage
    ['GET', '/address/bc1qxyz'],
    ['GET', '/address/bc1qxyz/txs'],
    ['GET', '/address/bc1qxyz/txs/summary'],
    ['GET', '/address/bc1qxyz/txs/mempool'],   // SDK pendingMints$
    ['GET', '/address/bc1qxyz/utxo'],          // SDK getUtxos, watch-only probe
    ['GET', `/scripthash/${T}`],
    ['GET', `/scripthash/${T}/txs`],
    ['GET', `/scripthash/${T}/txs/summary`],
    ['GET', `/scripthash/${T}/utxo`],
    ['GET', `/scripthash/${T}/txs/mempool`],   // ordpool-fe address paging, the unconfirmed part of a pubkey address
    // ordpool-fe address-history paging (rbitcoin keyset cursor)
    ['GET', '/address/bc1qxyz/txs/chain'],
    ['GET', `/address/bc1qxyz/txs/chain/${T}`],
    ['GET', `/address/bc1qxyz/txs/summary/${T}`],
    ['GET', `/scripthash/${T}/txs/chain`],
    ['GET', `/scripthash/${T}/txs/chain/${T}`],
    ['GET', `/scripthash/${T}/txs/summary/${T}`],
    ['GET', '/address-prefix/bc1qx'],          // search-form autocomplete
    ['GET', `/block/${T}`],
    ['GET', `/block/${T}/txs/25`],
    ['GET', `/block/${T}/txid/0`],
    ['GET', `/block/${T}/txids`],             // ordpool-parser testdata tool, block txid lists
    ['GET', `/block/${T}/header`],
    ['GET', '/block-height/840000'],
    ['GET', '/blocks/tip/height'],             // SDK esploraHistoryNode tipHeight, the wallet history of ordpool-fe and cubes
  ];
  const refused: Array<[string, string]> = [
    ['GET', '/blocks/tip/hash'],
    ['GET', '/blocks'],
    ['GET', '/blocks/tip/height/1'],
    ['POST', '/blocks/tip/height'],
    ['GET', '/mempool'],
    ['GET', '/mempool/txids'],
    ['GET', `/tx/${T}/raw`],
    ['GET', `/tx/${T}/merkle-proof`],
    ['GET', `/tx/${T}/outspends`],
    ['GET', `/block/${T}/raw`],
    ['GET', `/block/${T}/status`],
    // a cursor is a full txid, nothing else and nothing after it
    ['GET', '/address/bc1qxyz/txs/chain/abc'],
    ['GET', `/address/bc1qxyz/txs/chain/${T}/extra`],
    ['GET', `/address/bc1qxyz/txs/mempool/${T}`],
    ['GET', `/scripthash/${T}/txs/mempool/${T}`],
    ['GET', `/scripthash/${T}/txs/chain/${T}ff`],
    ['GET', `/scripthash/${T}/txs/summary/xyz`],
    ['POST', '/addresses/txs'],
    ['POST', '/scripthashes/txs/summary'],
    ['GET', '/asset/abc'],
    ['GET', '/tx'],
    ['DELETE', `/tx/${T}`],
  ];

  async function run(cases: Array<[string, string]>) {
    const seen: string[] = [];
    const electrs = await startFakeElectrs((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      req.resume();
      req.on('end', () => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); });
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    try {
      const statuses: string[] = [];
      for (const [method, path] of cases) {
        const body = method === 'POST' ? (path === '/tx' ? '0200' : '["0200"]') : undefined;
        const r = await fetchText(`${url}/api${path}`, { method }, body);
        statuses.push(`${method} ${path} ${r.status}`);
      }
      return { statuses, seen };
    } finally {
      await close(server);
      await close(electrs.server);
    }
  }

  test('every route our apps call reaches the server unchanged', async () => {
    const { statuses, seen } = await run(allowed);
    expect(statuses).toEqual(allowed.map(([m, p]) => `${m} ${p} 200`));
    expect(seen).toEqual(allowed.map(([m, p]) => `${m} ${p}`));
  });

  test('every other Esplora route answers 404 and never reaches the server', async () => {
    const { statuses, seen } = await run(refused);
    expect(statuses).toEqual(refused.map(([m, p]) => `${m} ${p} 404`));
    expect(seen).toEqual([]);
  });

  test('a refused route answers 404 with Cache-Control no-store', async () => {
    const electrs = await startFakeElectrs((_req, res) => { res.writeHead(200); res.end('ok'); });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/block/${T}/raw`);
      expect(r.status).toBe(404);
      expect(r.headers['cache-control']).toBe('no-store');
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

// Block 170 (2 transactions). The txids are electrs's answers to
// GET https://api.ordpool.space/api/block/<hash>/txid/0 and /txid/1, captured
// 2026-12-12; electrs serves /txids as `json_response(txids, TTL_LONG)`
// (ordpool-electrs src/rest.rs, GET block/<hash>/txids), a JSON array in
// block order with `Cache-Control: public, max-age=157784630`.
describe('GET /api/block/<hash>/txids', () => {
  const BLOCK_170 = '00000000d1145790a8694403d4063f323d499e655c83426834d4ce2f8dd4a2ee';
  const BLOCK_170_TXIDS = [
    'b1fea52486ce0c62bb442b530a3f0132b826c74e473d1f2c220bfa78111c5082',
    'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16',
  ];

  test('reaches electrs and returns its txid list with the immutable block Cache-Control', async () => {
    const seen: string[] = [];
    const electrs = await startFakeElectrs((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === `/block/${BLOCK_170}/txids`) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=157784630' });
        res.end(JSON.stringify(BLOCK_170_TXIDS));
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Block not found');
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api/block/${BLOCK_170}/txids`);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body)).toEqual(BLOCK_170_TXIDS);
      expect(r.headers['content-type']).toBe('application/json');
      expect(r.headers['cache-control']).toBe('public, max-age=86400, s-maxage=2592000');
      expect(seen).toEqual([`GET /block/${BLOCK_170}/txids`]);
    } finally {
      await close(server);
      await close(electrs.server);
    }
  });
});

// rbitcoin sends no Cache-Control; once /api/tx/ is in the Cloudflare Cache
// Rule every transaction path needs its own, or Cloudflare's default TTL
// would apply to a status or an outspend that changes.
describe('Cache-Control on the transaction routes', () => {
  const T = 'ab'.repeat(32);
  const txJson = (confirmed: boolean) => JSON.stringify({ txid: T, status: { confirmed } });

  async function through(path: string, answer: { status: number, body: string, headers?: http.OutgoingHttpHeaders }, method = 'GET') {
    const seenEncodings: Array<string | undefined> = [];
    const electrs = await startFakeElectrs((req, res) => {
      seenEncodings.push(req.headers['accept-encoding'] as string | undefined);
      req.resume();
      res.writeHead(answer.status, { 'content-type': 'application/json', 'cache-control': 'public, max-age=999999', ...answer.headers });
      res.end(answer.body);
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(electrs.url, () => undefined, null));
    const { server, url } = await startServer(app);
    try {
      const r = await fetchText(`${url}/api${path}`, { method, headers: { 'accept-encoding': 'gzip, br' } });
      return { status: r.status, cc: r.headers['cache-control'], body: r.body, seenEncodings };
    } finally {
      await close(server);
      await close(electrs.server);
    }
  }

  test('the values', () => {
    expect(TX_CACHE_CONTROL).toEqual({
      confirmed: 'public, max-age=60, s-maxage=3600',
      unconfirmed: 'public, max-age=5, s-maxage=5',
      mutable: 'public, max-age=5, s-maxage=5',
      error: 'no-store',
    });
  });

  test('a confirmed tx: an hour at the edge; unconfirmed: 5 s; the server\'s own header never wins', async () => {
    const c = await through(`/tx/${T}`, { status: 200, body: txJson(true) });
    expect([c.status, c.cc]).toEqual([200, 'public, max-age=60, s-maxage=3600']);
    expect(JSON.parse(c.body).txid).toBe(T);
    const u = await through(`/tx/${T}`, { status: 200, body: txJson(false) });
    expect([u.status, u.cc]).toEqual([200, 'public, max-age=5, s-maxage=5']);
  });

  test('the tx detail is asked for uncompressed, so its confirmation can be read', async () => {
    const c = await through(`/tx/${T}`, { status: 200, body: txJson(true) });
    expect(c.seenEncodings).toEqual(['identity']);
  });

  test('hex, status and outspend: 5 s', async () => {
    expect((await through(`/tx/${T}/hex`, { status: 200, body: '0200' })).cc).toBe('public, max-age=5, s-maxage=5');
    expect((await through(`/tx/${T}/status`, { status: 200, body: '{"confirmed":true}' })).cc).toBe('public, max-age=5, s-maxage=5');
    expect((await through(`/tx/${T}/outspend/0`, { status: 200, body: '{"spent":false}' })).cc).toBe('public, max-age=5, s-maxage=5');
  });

  test('a not-found or failing answer is no-store on every transaction path', async () => {
    for (const path of [`/tx/${T}`, `/tx/${T}/hex`, `/tx/${T}/status`, `/tx/${T}/outspend/1`]) {
      const r = await through(path, { status: 404, body: 'Transaction not found' });
      expect([path, r.status, r.cc]).toEqual([path, 404, 'no-store']);
    }
    expect((await through(`/tx/${T}`, { status: 503, body: 'busy' })).cc).toBe('no-store');
  });

  test('the tip height 5 s, a failing answer no-store', async () => {
    const r = await through('/blocks/tip/height', { status: 200, body: '981276' });
    expect([r.status, r.body, r.cc]).toEqual([200, '981276', 'public, max-age=5, s-maxage=5']);
    expect((await through('/blocks/tip/height', { status: 503, body: 'busy' })).cc).toBe('no-store');
  });

  test('other routes keep what the server sent', async () => {
    expect((await through(`/address/bc1q/utxo`, { status: 200, body: '[]' })).cc).toBe('public, max-age=999999');
    expect((await through('/txs/outspends?txids=' + T, { status: 200, body: '[]' })).cc).toBe('public, max-age=999999');
  });
});
