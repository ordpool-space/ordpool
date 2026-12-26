import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { createElectrsProxyMiddleware, publicQuery } from '../electrs-proxy-middleware';
import { corsDecision, ordpoolCors } from '../ordpool-cors-middleware';
import {
  ClassLimits, clientKey, EsploraProxyLimiter, EsploraProxyLimitsConfig, esploraProxyLimitsFromConfig, esploraRouteClass, EsploraRouteClass,
} from '../api/_ordpool/esplora-proxy-limits';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: <T>(tx: T): T => tx }));

const T = 'ab'.repeat(32);

function limitsOf(over: Partial<Record<EsploraRouteClass, Partial<ClassLimits>>> = {}, rest: Partial<EsploraProxyLimitsConfig> = {}): EsploraProxyLimitsConfig {
  const base: ClassLimits = { concurrency: 8, perClient: 8, maxWaitMs: 1000, maxQueue: 100 };
  return {
    classes: {
      address: { ...base, ...over.address }, tx: { ...base, ...over.tx },
      block: { ...base, ...over.block }, broadcast: { ...base, ...over.broadcast },
    },
    retryAfterS: 5, upstreamTimeoutMs: 15_000, statsIntervalMs: 0, ...rest,
  };
}

describe('configured limits', () => {
  test('the defaults: global counts after rbitcoin, a small share per client, waits of 5 and 10 s', () => {
    expect(esploraProxyLimitsFromConfig()).toEqual({
      classes: {
        address: { concurrency: 8, perClient: 2, maxWaitMs: 10000, maxQueue: 1000 },
        tx: { concurrency: 64, perClient: 4, maxWaitMs: 5000, maxQueue: 1000 },
        block: { concurrency: 32, perClient: 4, maxWaitMs: 5000, maxQueue: 1000 },
        broadcast: { concurrency: 8, perClient: 2, maxWaitMs: 10000, maxQueue: 1000 },
      },
      retryAfterS: 5, upstreamTimeoutMs: 15000, statsIntervalMs: 300000,
    });
  });

  test('route classes', () => {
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
});

describe('clientKey', () => {
  test('IPv4 as is, IPv6 by its /64 in any notation, IPv4-mapped as IPv4, socket address without the header', () => {
    expect(clientKey('203.0.113.7', '127.0.0.1')).toBe('203.0.113.7');
    expect(clientKey('2001:db8:1:2::5', undefined)).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:0DB8:0001:0002:ffff:0:0:1', undefined)).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:db8:1:3::5', undefined)).toBe('2001:db8:1:3::/64');
    expect(clientKey('::ffff:203.0.113.7', undefined)).toBe('203.0.113.7');
    expect(clientKey(['198.51.100.1', '198.51.100.2'], undefined)).toBe('198.51.100.1');
    expect(clientKey(undefined, '::1')).toBe('0:0:0:0::/64');
    expect(clientKey(undefined, '127.0.0.1')).toBe('127.0.0.1');
    expect(clientKey(undefined, undefined)).toBe('unknown');
  });
});

describe('EsploraProxyLimiter queue (fake clock)', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(1_000_000); });
  afterEach(() => { jest.useRealTimers(); });
  const flush = (): Promise<void> => Promise.resolve();

  test('a request beyond the class limit waits and runs when a slot frees; the wait is counted', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ tx: { concurrency: 1, maxWaitMs: 5000 } }).classes);
    const first = await l.acquire('tx', 'a').granted;
    let second: (() => void) | null | undefined;
    l.acquire('tx', 'b').granted.then((r) => { second = r; });
    await flush();
    expect([second, l.active('tx'), l.waiting('tx')]).toEqual([undefined, 1, 1]);
    jest.advanceTimersByTime(1200);
    first!(); // why: the class was empty, so the first acquire was granted
    await flush();
    expect(typeof second).toBe('function');
    expect([l.active('tx'), l.waiting('tx')]).toEqual([1, 0]);
    expect(l.statsLine()).toContain('tx active=1 waiting=0 granted=2 refused=0 (queue full 0, wait 0) wait avg=600ms max=1200ms');
  });

  test('the wait runs out at maxWaitMs: refused, out of the queue, counted', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ address: { concurrency: 1, maxWaitMs: 10000 } }).classes);
    await l.acquire('address', 'a').granted;
    let waited: (() => void) | null | undefined;
    l.acquire('address', 'b').granted.then((r) => { waited = r; });
    jest.advanceTimersByTime(9999);
    await flush();
    expect(waited).toBeUndefined();
    jest.advanceTimersByTime(1);
    await flush();
    expect(waited).toBeNull();
    expect(l.waiting('address')).toBe(0);
    expect(l.statsLine()).toContain('address active=1 waiting=0 granted=1 refused=1 (queue full 0, wait 1)');
  });

  test('a full queue refuses at once', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ block: { concurrency: 1, maxQueue: 2 } }).classes);
    await l.acquire('block', 'a').granted;
    l.acquire('block', 'b');
    l.acquire('block', 'c');
    expect(await l.acquire('block', 'd').granted).toBeNull();
    expect(l.waiting('block')).toBe(2);
    expect(l.statsLine()).toContain('block active=1 waiting=2 granted=1 refused=1 (queue full 1, wait 0)');
  });

  test('one client fills at most a quarter of the queue; another client still finds a place', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ block: { concurrency: 1, maxQueue: 8 } }).classes);
    await l.acquire('block', 'a').granted;
    l.acquire('block', 'b');
    const second = l.acquire('block', 'b');
    expect(await l.acquire('block', 'b').granted).toBeNull();
    expect(l.waiting('block')).toBe(2);
    l.acquire('block', 'c');
    expect(l.waiting('block')).toBe(3);
    second.cancel();
    l.acquire('block', 'b');
    expect(l.waiting('block')).toBe(3);
  });

  test('one client holds at most its share; another client runs past its waiting requests', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ address: { concurrency: 3, perClient: 2 } }).classes);
    const a1 = await l.acquire('address', 'spammer').granted;
    await l.acquire('address', 'spammer').granted;
    let a3: (() => void) | null | undefined;
    l.acquire('address', 'spammer').granted.then((r) => { a3 = r; });
    const b1 = await l.acquire('address', 'visitor').granted;
    await flush();
    expect([typeof b1, a3, l.active('address'), l.waiting('address')]).toEqual(['function', undefined, 3, 1]);

    let b2: (() => void) | null | undefined;
    l.acquire('address', 'visitor').granted.then((r) => { b2 = r; });
    b1!(); // why: granted above
    await flush();
    // The free slot goes to the visitor, the spammer is still at its share.
    expect([typeof b2, a3]).toEqual(['function', undefined]);
    a1!(); // why: granted above
    await flush();
    expect(typeof a3).toBe('function');
  });

  test('cancel leaves the queue, or gives back a granted slot; a release frees once', async () => {
    const l = new EsploraProxyLimiter(limitsOf({ tx: { concurrency: 1 } }).classes);
    const t1 = l.acquire('tx', 'a');
    const r1 = await t1.granted;
    const t2 = l.acquire('tx', 'b');
    expect(l.waiting('tx')).toBe(1);
    t2.cancel();
    expect([await t2.granted, l.waiting('tx')]).toEqual([null, 0]);
    r1!(); // why: granted above
    r1!(); // why: granted above
    expect(l.active('tx')).toBe(0);
    const t3 = l.acquire('tx', 'c');
    await t3.granted;
    t3.cancel();
    expect(l.active('tx')).toBe(0);
  });

  test('the stats line resets its period counters', async () => {
    const l = new EsploraProxyLimiter(limitsOf().classes);
    (await l.acquire('broadcast', 'a').granted)!(); // why: empty class, granted
    expect(l.statsLine()).toContain('broadcast active=0 waiting=0 granted=1 refused=0');
    expect(l.statsLine()).toContain('broadcast active=0 waiting=0 granted=0 refused=0');
  });
});

function listen(server: http.Server): Promise<string> {
  // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}
function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((r) => server.close(() => r()));
}
function get(url: string, headers: http.OutgoingHttpHeaders = {}): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    }).on('error', reject);
  });
}
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Wait until `cond` holds (state, not time); fail after 5 s. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await tick();
  }
}

/** An upstream that holds every request until `releaseAll()`, recording URLs and connections closed before an answer. */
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

async function proxyApp(upstreamUrl: string, limits = limitsOf()) {
  const limiter = new EsploraProxyLimiter(limits.classes);
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(upstreamUrl, () => undefined, null, limits, limiter));
  const server = http.createServer(app);
  return { server, url: await listen(server), limiter };
}

describe('limit is lowered to the route maximum', () => {
  test('100 on /txs and /txs/chain, 5000 on /txs/summary, smaller values unchanged', () => {
    expect(publicQuery('/address/a/txs?limit=101')).toBe('/address/a/txs?limit=100');
    expect(publicQuery(`/address/a/txs/chain/${T}?limit=9999&order=asc`)).toBe(`/address/a/txs/chain/${T}?limit=100&order=asc`);
    expect(publicQuery(`/scripthash/${T}/txs/chain?order=desc&limit=100`)).toBe(`/scripthash/${T}/txs/chain?order=desc&limit=100`);
    expect(publicQuery('/address/a/txs?limit=25')).toBe('/address/a/txs?limit=25');
    expect(publicQuery('/address/a/txs/summary?limit=5001')).toBe('/address/a/txs/summary?limit=5000');
    expect(publicQuery(`/address/a/txs/summary/${T}?limit=9999`)).toBe(`/address/a/txs/summary/${T}?limit=5000`);
    expect(publicQuery('/address/a/txs/summary?limit=5000')).toBe('/address/a/txs/summary?limit=5000');
    expect(publicQuery('/address/a/txs/summary?limit=1000')).toBe('/address/a/txs/summary?limit=1000');
    expect(publicQuery('/address/a/txs/summary?limit=150')).toBe('/address/a/txs/summary?limit=150');
  });
});

describe('after_txid belongs to /txs only', () => {
  test('kept on /txs and /txs/summary, dropped on /txs/chain (cursor in the path)', () => {
    expect(publicQuery(`/address/a/txs?after_txid=${T}`)).toBe(`/address/a/txs?after_txid=${T}`);
    expect(publicQuery(`/scripthash/${T}/txs?after_txid=${T}`)).toBe(`/scripthash/${T}/txs?after_txid=${T}`);
    expect(publicQuery(`/address/a/txs/summary?after_txid=${T}`)).toBe(`/address/a/txs/summary?after_txid=${T}`);
    expect(publicQuery(`/address/a/txs/chain?after_txid=${T}`)).toBe('/address/a/txs/chain');
    expect(publicQuery(`/address/a/txs/chain/${T}?after_txid=${T}&order=asc`)).toBe(`/address/a/txs/chain/${T}?order=asc`);
    expect(publicQuery(`/scripthash/${T}/txs/chain?limit=50&after_txid=${T}`)).toBe(`/scripthash/${T}/txs/chain?limit=50`);
  });

  test('the upstream never sees after_txid on /txs/chain, and does on /txs', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url);
    try {
      const chain = get(`${proxy.url}/api/address/a/txs/chain?after_txid=${T}`);
      const txs = get(`${proxy.url}/api/address/a/txs?after_txid=${T}`);
      await until(() => up.seen.length === 2, 'both upstream');
      expect([...up.seen].sort()).toEqual(['/address/a/txs/chain', `/address/a/txs?after_txid=${T}`].sort());
      up.releaseAll();
      expect([(await chain).status, (await txs).status]).toEqual([200, 200]);
    } finally { await close(proxy.server); await close(up.server); }
  });
});

describe('the proxy with the limiter', () => {
  test('/txs/outspends: 50 txids reach the upstream, 51 are 400 and do not', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url);
    try {
      const fifty = Array.from({ length: 50 }, () => T).join(',');
      const pending = get(`${proxy.url}/api/txs/outspends?txids=${fifty}`);
      await until(() => up.seen.length === 1, 'the 50-txid request upstream');
      up.releaseAll();
      expect((await pending).status).toBe(200);
      const r = await get(`${proxy.url}/api/txs/outspends?txids=${fifty},${T}`);
      expect([r.status, r.body]).toEqual([400, 'at most 50 txids']);
      expect(up.seen).toHaveLength(1);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('two IPs: the one over its share waits, the other is served at once', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url, limitsOf({ address: { concurrency: 4, perClient: 2, maxWaitMs: 5000 } }));
    const A = { 'cf-connecting-ip': '203.0.113.1' };
    const B = { 'cf-connecting-ip': '198.51.100.9' };
    try {
      const a: Promise<{ status: number }>[] = [];
      a.push(get(`${proxy.url}/api/address/a1`, A));
      await until(() => up.seen.length === 1, 'a1 upstream');
      a.push(get(`${proxy.url}/api/address/a2`, A));
      await until(() => up.seen.length === 2, 'a2 upstream');
      a.push(get(`${proxy.url}/api/address/a3`, A));
      await until(() => proxy.limiter.waiting('address') === 1, 'a3 waiting');
      const b = [1, 2].map((i) => get(`${proxy.url}/api/address/b${i}`, B));
      await until(() => up.seen.length === 4, 'b1 and b2 upstream');
      expect([...up.seen].sort()).toEqual(['/address/a1', '/address/a2', '/address/b1', '/address/b2']);
      expect(proxy.limiter.waiting('address')).toBe(1);
      up.releaseAll();
      await until(() => up.seen.includes('/address/a3'), 'a3 upstream after the release');
      up.releaseAll();
      expect((await Promise.all([...a, ...b])).map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('a wait that runs out is 503 with Retry-After, a full queue too, and neither reaches the upstream', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url, limitsOf({ block: { concurrency: 1, maxWaitMs: 150, maxQueue: 1 } }));
    try {
      const held = get(`${proxy.url}/api/block-height/1`);
      await until(() => up.seen.length === 1, 'the first request upstream');
      const waiting = get(`${proxy.url}/api/block-height/2`);
      await until(() => proxy.limiter.waiting('block') === 1, 'the second request waiting');
      const full = await get(`${proxy.url}/api/block-height/3`);
      expect([full.status, full.body, full.headers['retry-after']]).toEqual([503, 'busy, retry shortly', '5']);
      const timedOutWait = await waiting;
      expect([timedOutWait.status, timedOutWait.headers['retry-after']]).toEqual([503, '5']);
      expect(up.seen).toEqual(['/block-height/1']);
      up.releaseAll();
      expect((await held).status).toBe(200);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('a client that leaves while waiting leaves the queue and never reaches the upstream', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url, limitsOf({ tx: { concurrency: 1, maxWaitMs: 5000 } }));
    try {
      const held = get(`${proxy.url}/api/tx/${T}`);
      await until(() => up.seen.length === 1, 'the first request upstream');
      const req = http.get(`${proxy.url}/api/tx/${'cd'.repeat(32)}`);
      req.on('error', () => undefined);
      await until(() => proxy.limiter.waiting('tx') === 1, 'the second request waiting');
      req.destroy();
      await until(() => proxy.limiter.waiting('tx') === 0, 'the second request out of the queue');
      up.releaseAll();
      expect((await held).status).toBe(200);
      await until(() => proxy.limiter.active('tx') === 0, 'the slot free');
      expect(up.seen).toEqual([`/tx/${T}`]);
      expect(proxy.limiter.active('tx')).toBe(0);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('a client that goes away during the upstream request ends it and frees the slot', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url);
    try {
      const req = http.get(`${proxy.url}/api/address/gone`);
      req.on('error', () => undefined);
      await until(() => up.seen.length === 1, 'the request upstream');
      expect(proxy.limiter.active('address')).toBe(1);
      req.destroy();
      await until(() => up.closedEarly.length === 1 && proxy.limiter.active('address') === 0, 'upstream closed, slot free');
      expect(up.closedEarly).toEqual(['/address/gone']);
      expect(proxy.limiter.active('address')).toBe(0);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('the shared limiter (proxy and visitor paths) writes its stats line every 5 minutes, not per request', () => {
    jest.useFakeTimers();
    try {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const mod = require('../api/_ordpool/esplora-proxy-limits');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const log = require('../logger').default;
        log.info.mockClear();
        const limiter = mod.sharedEsploraLimiter();
        expect(mod.sharedEsploraLimiter()).toBe(limiter);
        jest.advanceTimersByTime(299999);
        expect(log.info).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(log.info.mock.calls.map((c: unknown[]) => c[0])).toEqual([expect.stringMatching(/^Esplora proxy: address active=0 waiting=0 granted=0 refused=0/)]);
      });
    } finally { jest.clearAllTimers(); jest.useRealTimers(); }
  });
});

// The browser reads an error answer only when it carries the CORS headers; a
// 5xx without them reaches the page as a CORS failure and the page cannot show
// its error state. index.ts mounts ordpoolCors ahead of the proxy, as here.
describe('every error answer of the proxy carries the CORS headers of a 200', () => {
  const ORIGIN = 'https://ordpool.space';
  const cors = (h: http.IncomingHttpHeaders) => Object.fromEntries(Object.entries(h).filter(([k]) => k.startsWith('access-control-')));

  async function corsProxyApp(upstreamUrl: string, limits = limitsOf()) {
    const limiter = new EsploraProxyLimiter(limits.classes);
    const app = express();
    app.use(ordpoolCors);
    app.use('/api', createElectrsProxyMiddleware(upstreamUrl, () => undefined, null, limits, limiter));
    const server = http.createServer(app);
    return { server, url: await listen(server), limiter };
  }

  test('503 busy, 503 upstream timeout, 502 and 501 carry the same Access-Control-* headers as a 200 on their path', async () => {
    const up = await holdingUpstream();
    const proxy = await corsProxyApp(up.url, limitsOf({ tx: { concurrency: 1, maxWaitMs: 50 } }, { upstreamTimeoutMs: 300 }));
    const closed = await corsProxyApp('http://127.0.0.1:9');
    // The headers a 200 carries on `path`, the allow-origin as ordpoolCors decides it there.
    const okHeaders = async (path: string) => {
      const pending = get(`${proxy.url}${path}`, { origin: ORIGIN });
      await until(() => up.seen.some((u) => path.endsWith(u)), `${path} upstream`);
      up.releaseAll();
      const ok = await pending;
      expect(ok.status).toBe(200);
      expect(ok.headers['access-control-allow-origin']).toBe(corsDecision(path, ORIGIN).allowOrigin);
      return cors(ok.headers);
    };
    try {
      const txPath = `/api/tx/${T}`;
      const txOk = await okHeaders(txPath);
      const blockOk = await okHeaders('/api/block-height/1');

      const held = get(`${proxy.url}${txPath}`, { origin: ORIGIN });
      await until(() => proxy.limiter.active('tx') === 1, 'the tx slot taken');
      const busy = await get(`${proxy.url}/api/tx/${'cd'.repeat(32)}`, { origin: ORIGIN });
      expect([busy.status, cors(busy.headers)]).toEqual([503, txOk]);
      const timedOut = await held;
      expect([timedOut.status, timedOut.body, timedOut.headers['retry-after'], cors(timedOut.headers)]).toEqual([503, 'upstream timeout', '5', txOk]);

      const timeout = await get(`${proxy.url}/api/block-height/1`, { origin: ORIGIN });
      expect([timeout.status, timeout.headers['retry-after'], cors(timeout.headers)]).toEqual([503, '5', blockOk]);
      const unreachable = await get(`${closed.url}/api/block-height/1`, { origin: ORIGIN });
      expect([unreachable.status, cors(unreachable.headers)]).toEqual([502, blockOk]);

      const unpaged = await get(`${proxy.url}/api/address/bc1q/txs/chain?offset=25`, { origin: ORIGIN });
      expect(unpaged.status).toBe(501);
      expect(unpaged.headers['access-control-allow-origin']).toBe(corsDecision('/api/address/bc1q/txs/chain', ORIGIN).allowOrigin);
    } finally {
      up.releaseAll();
      await close(proxy.server); await close(closed.server); await close(up.server);
    }
  });
});

// The upstream deadline is an idle timeout: it runs from the upstream request
// and starts again with every sign of life from the upstream (its headers, each
// body chunk), so a slow but streaming answer is never cut. It runs on the
// global timers, so fake time drives it exactly; setImmediate and nextTick stay
// real, so the loopback sockets keep working.
describe('the upstream deadline, on fake time', () => {
  const DEADLINE = 1000;
  const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
  /** Wait until `cond` holds, by event-loop turns (no timer involved). */
  async function settle(cond: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 20_000 && !cond(); i++) { await turn(); }
    if (!cond()) { throw new Error(`not reached: ${what}`); }
  }
  /** Event-loop turns enough for an answer already on its way to arrive. */
  async function turns(n = 500): Promise<void> { for (let i = 0; i < n; i++) { await turn(); } }

  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }); });
  afterEach(() => { jest.useRealTimers(); });

  test('no answer at the deadline minus 1 ms, 503 with Retry-After at the deadline; the upstream connection is closed and the slot freed', async () => {
    const up = await holdingUpstream();
    const proxy = await proxyApp(up.url, limitsOf({}, { upstreamTimeoutMs: DEADLINE }));
    try {
      let answer: { status: number, body: string, headers: http.IncomingHttpHeaders } | null = null;
      let failed: Error | null = null;
      // Caught here, so a request cut when this test closes its servers stays this test's error.
      get(`${proxy.url}/api/block-height/1`).then((r) => { answer = r; }, (e: Error) => { failed = e; });
      await settle(() => up.seen.length === 1, 'the request upstream');
      jest.advanceTimersByTime(DEADLINE - 1);
      await turns();
      expect([answer, failed]).toEqual([null, null]);
      jest.advanceTimersByTime(1);
      await settle(() => answer !== null, 'the 503');
      expect(answer).toEqual(expect.objectContaining({ status: 503, body: 'upstream timeout' }));
      expect(answer?.headers['retry-after']).toBe('5');
      await settle(() => up.closedEarly.length === 1 && proxy.limiter.active('block') === 0, 'upstream closed, slot free');
      expect(up.closedEarly).toEqual(['/block-height/1']);
    } finally { await close(proxy.server); await close(up.server); }
  });

  test('an upstream that sends a chunk every deadline minus 1 ms for longer than 3 deadlines is not cut', async () => {
    const held: http.ServerResponse[] = [];
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.flushHeaders();
      held.push(res);
    });
    const upUrl = await listen(server);
    const proxy = await proxyApp(upUrl, limitsOf({}, { upstreamTimeoutMs: DEADLINE }));
    try {
      let status = 0;
      let received = '';
      let ended = false;
      let failed: Error | null = null;
      http.get(`${proxy.url}/api/block-height/1`, (res) => {
        status = res.statusCode || 0;
        res.setEncoding('utf8');
        res.on('data', (c: string) => { received += c; });
        res.on('end', () => { ended = true; });
        res.on('error', (e) => { failed = e; });
      }).on('error', (e) => { failed = e; });
      // The proxy passes the headers on with the first body chunk.
      await settle(() => held.length === 1, 'the request upstream, its headers answered');
      const CHUNKS = 4; // 4 x 999 ms, past 3 deadlines
      for (let i = 0; i < CHUNKS; i++) {
        jest.advanceTimersByTime(DEADLINE - 1);
        held[0].write(`c${i};`);
        await settle(() => received.endsWith(`c${i};`) || failed !== null || ended, `chunk ${i}`);
        expect([failed, ended]).toEqual([null, false]);
      }
      held[0].end('done');
      await settle(() => ended || failed !== null, 'the end');
      expect([status, received, failed]).toEqual([200, 'c0;c1;c2;c3;done', null]);
    } finally { await close(proxy.server); await close(server); }
  });
});
