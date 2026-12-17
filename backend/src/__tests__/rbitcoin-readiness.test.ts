import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: <T>(tx: T): T => tx }));
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: {}, bitcoinCoreApi: {} }));
jest.mock('../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: { getNetworkInfo: () => new Promise(() => undefined) } }));

import config from '../config';
import logger from '../logger';
import {
  DEFAULT_READYZ_URL, EsploraNotReadyError, esploraIsReady, esploraReadiness, RbitcoinReadiness, setEsploraReadiness,
} from '../api/_ordpool/rbitcoin-readiness';
import { createElectrsProxyMiddleware } from '../electrs-proxy-middleware';
import { corsDecision, ordpoolCors } from '../ordpool-cors-middleware';
import { EsploraProxyLimiter, EsploraProxyLimitsConfig, esploraVisitorSlot } from '../api/_ordpool/esplora-proxy-limits';
import { makeEsploraFetch } from '../api/_ordpool/esplora-fetch';
import ElectrsApi from '../api/bitcoin/esplora-api';
import backendInfo from '../api/backend-info';

/**
 * rbitcoin's `/readyz` answers, verbatim from rbitcoin ea88e6706
 * `crates/rbitcoin-node/src/health.rs` (`readyz`): 200 "ok\n", or 503
 * "not ready: <reason>\n". The reason is the one rbitcoin names for up to 15
 * minutes after a restart (TODOS.md, "Uniform address paging").
 */
const READY = { status: 200, body: 'ok\n' };
const NOT_READY = { status: 503, body: 'not ready: mempool not yet checked against the peer\n' };

type Answer = { status: number, body: string };

/** A fetch that answers `/readyz` from `answers` in turn (an Error rejects), recording each call. */
function readyzFetch(answers: (Answer | Error)[]): { fetchFn: typeof fetch, calls: number } {
  const state = { calls: 0, fetchFn: undefined as unknown as typeof fetch };
  state.fetchFn = (async () => {
    const a = answers[Math.min(state.calls, answers.length - 1)];
    state.calls++;
    if (a instanceof Error) { throw a; }
    return new Response(a.body, { status: a.status });
  }) as typeof fetch;
  return state;
}

/** A gate already polled into the state `answer` gives. */
async function gateAfter(answer: Answer): Promise<RbitcoinReadiness> {
  const g = new RbitcoinReadiness('http://127.0.0.1:9/readyz', readyzFetch([answer]).fetchFn);
  await g.poll();
  return g;
}

const notices = (): string[] => (logger.notice as jest.Mock).mock.calls.map((c) => c[0]);
const warnings = (): string[] => (logger.warn as jest.Mock).mock.calls.map((c) => c[0]);

beforeEach(() => {
  (logger.notice as jest.Mock).mockClear();
  (logger.warn as jest.Mock).mockClear();
  (logger.info as jest.Mock).mockClear();
});

describe('RbitcoinReadiness: fail closed on /readyz', () => {
  test('starts not ready, before any answer', () => {
    const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, readyzFetch([READY]).fetchFn);
    expect([g.isReady(), g.why()]).toEqual([false, 'not yet checked']);
  });

  test('ready on "ok", not ready at once on the first other answer, with rbitcoin\'s reason', async () => {
    const f = readyzFetch([READY, NOT_READY, READY]);
    const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, f.fetchFn);
    await g.poll();
    expect([g.isReady(), g.why()]).toEqual([true, 'ok']);
    await g.poll();
    expect([g.isReady(), g.why()]).toEqual([false, 'not ready: mempool not yet checked against the peer']);
    await g.poll();
    expect(g.isReady()).toBe(true);
  });

  test('a 200 without "ok" is not ready', async () => {
    const g = await gateAfter({ status: 200, body: 'starting' });
    expect([g.isReady(), g.why()]).toEqual([false, 'starting']);
  });

  test('one failed poll keeps the state, the second in a row turns it not ready; an answer in between resets the count', async () => {
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:9332');
    const f = readyzFetch([READY, refused, READY, refused, refused]);
    const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, f.fetchFn);
    await g.poll();
    await g.poll();
    expect(g.isReady()).toBe(true);
    await g.poll();
    await g.poll();
    expect(g.isReady()).toBe(true);
    await g.poll();
    expect([g.isReady(), g.why()]).toEqual([false, 'readyz unreachable: connect ECONNREFUSED 127.0.0.1:9332']);
  });

  test('a poll without an answer within 2 s counts as failed', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const hanging = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
      const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, readyzFetch([READY]).fetchFn);
      await g.poll();
      (g as unknown as { fetchFn: typeof fetch }).fetchFn = hanging;
      for (let i = 0; i < 2; i++) {
        const p = g.poll();
        await jest.advanceTimersByTimeAsync(1999);
        expect(g.isReady()).toBe(true);
        await jest.advanceTimersByTimeAsync(1);
        await p;
      }
      expect([g.isReady(), g.why()]).toEqual([false, 'readyz unreachable: no answer within 2000 ms']);
    } finally { jest.useRealTimers(); }
  });

  test('one journal line per change of state', async () => {
    const f = readyzFetch([READY, READY, NOT_READY, NOT_READY, READY]);
    const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, f.fetchFn);
    for (let i = 0; i < 5; i++) { await g.poll(); }
    expect(notices()).toEqual([`Esplora upstream ready (${DEFAULT_READYZ_URL})`, `Esplora upstream ready (${DEFAULT_READYZ_URL})`]);
    expect(warnings()).toEqual(['Esplora upstream not ready, gating Esplora requests: not ready: mempool not yet checked against the peer']);
  });

  test('start() asks at once and then every 5 s after each answer; stop() ends it', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const f = readyzFetch([READY]);
      const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, f.fetchFn);
      g.start();
      await jest.advanceTimersByTimeAsync(0);
      expect([f.calls, g.isReady()]).toEqual([1, true]);
      await jest.advanceTimersByTimeAsync(4999);
      expect(f.calls).toBe(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(f.calls).toBe(2);
      g.stop();
      await jest.advanceTimersByTimeAsync(15_000);
      expect(f.calls).toBe(2);
    } finally { jest.useRealTimers(); }
  });
});

describe('the production gate follows the Esplora socket', () => {
  const saved = { socket: config.ESPLORA.UNIX_SOCKET_PATH, url: config.ESPLORA.READYZ_URL };
  afterEach(() => {
    config.ESPLORA.UNIX_SOCKET_PATH = saved.socket;
    config.ESPLORA.READYZ_URL = saved.url;
    setEsploraReadiness(undefined);
  });

  test('without a socket (electrs, which has no /readyz) there is no gate and Esplora may always be asked', () => {
    config.ESPLORA.UNIX_SOCKET_PATH = null;
    setEsploraReadiness(undefined);
    expect(esploraReadiness()).toBeNull();
    expect(esploraIsReady()).toBe(true);
  });

  test('with a socket the gate asks rbitcoin\'s default health listener and is closed until the first "ok"', () => {
    config.ESPLORA.UNIX_SOCKET_PATH = '/run/rbitcoin/esplora.sock';
    config.ESPLORA.READYZ_URL = '';
    setEsploraReadiness(undefined);
    expect(esploraReadiness()?.url).toBe('http://127.0.0.1:9332/readyz');
    expect(esploraIsReady()).toBe(false);
  });

  test('ESPLORA.READYZ_URL names another listener', () => {
    config.ESPLORA.UNIX_SOCKET_PATH = '/run/rbitcoin/esplora.sock';
    config.ESPLORA.READYZ_URL = 'http://127.0.0.1:19332/readyz';
    setEsploraReadiness(undefined);
    expect(esploraReadiness()?.url).toBe('http://127.0.0.1:19332/readyz');
  });

  test('backend-info carries esploraReady', async () => {
    setEsploraReadiness(await gateAfter(NOT_READY));
    expect(backendInfo.getBackendInfo().esploraReady).toBe(false);
    setEsploraReadiness(await gateAfter(READY));
    expect(backendInfo.getBackendInfo().esploraReady).toBe(true);
    setEsploraReadiness(null);
    expect(backendInfo.getBackendInfo().esploraReady).toBe(true);
  });
});

// --- Real sockets: an Esplora stub on a unix socket that records every request.

function listen(server: http.Server, where: string | number): Promise<void> {
  return new Promise((r) => typeof where === 'string' ? server.listen(where, () => r()) : server.listen(where, '127.0.0.1', () => r()));
}
function close(server: http.Server): Promise<void> {
  return new Promise((r) => server.close(() => r()));
}
function request(url: string, method = 'GET', headers: http.OutgoingHttpHeaders = {}, body?: string): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    if (body !== undefined) { req.write(body); }
    req.end();
  });
}

async function esploraSocket(): Promise<{ socketPath: string, seen: string[], stop: () => Promise<void> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readyz-'));
  const socketPath = path.join(dir, 'esplora.sock');
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ from: 'rbitcoin' }));
    });
  });
  await listen(server, socketPath);
  return { socketPath, seen, stop: async () => { await close(server); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function limits(): EsploraProxyLimitsConfig {
  const c = { concurrency: 8, perClient: 8, maxWaitMs: 1000, maxQueue: 100 };
  return { classes: { address: c, tx: c, block: c, broadcast: c }, retryAfterS: 5, upstreamTimeoutMs: 15_000, statsIntervalMs: 0 };
}

const ORIGIN = 'https://ordpool.space';
const T = 'ab'.repeat(32);
const ROUTES: [string, string][] = [
  ['GET', '/address/bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel/txs/chain?order=desc&limit=25&offset=25'],
  ['GET', `/tx/${T}`],
  ['GET', '/block-height/1'],
  ['POST', '/tx'],
];

describe('the proxy while rbitcoin is not ready', () => {
  async function proxy(socketPath: string | null, gate: RbitcoinReadiness | null) {
    const limiter = new EsploraProxyLimiter(limits().classes);
    const app = express();
    app.use(ordpoolCors);
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:9', () => undefined, socketPath, limits(), limiter, '', gate));
    const server = http.createServer(app);
    await listen(server, 0);
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, limiter, stop: () => close(server) };
  }

  test.each(ROUTES)('%s %s answers 503 "upstream not ready", Retry-After 15, no-store, with CORS; rbitcoin is not asked', async (method, route) => {
    const s = await esploraSocket();
    const p = await proxy(s.socketPath, await gateAfter(NOT_READY));
    try {
      const r = await request(`${p.url}/api${route}`, method, { origin: ORIGIN, 'content-type': 'text/plain' }, method === 'POST' ? '00' : undefined);
      expect([r.status, r.body, r.headers['retry-after'], r.headers['cache-control']]).toEqual([503, 'upstream not ready', '15', 'no-store']);
      expect(r.headers['access-control-allow-origin']).toBe(corsDecision(`/api${route.split('?')[0]}`, ORIGIN).allowOrigin);
      expect(s.seen).toEqual([]);
    } finally { await p.stop(); await s.stop(); }
  });

  test('the stats line counts the gated requests', async () => {
    const s = await esploraSocket();
    const p = await proxy(s.socketPath, await gateAfter(NOT_READY));
    try {
      await request(`${p.url}/api/tx/${T}`);
      await request(`${p.url}/api/block-height/1`);
      expect(p.limiter.statsLine()).toMatch(/; not ready gated=2$/);
      expect(p.limiter.statsLine()).toMatch(/; not ready gated=0$/);
    } finally { await p.stop(); await s.stop(); }
  });

  test('once ready the same routes reach rbitcoin', async () => {
    const s = await esploraSocket();
    const p = await proxy(s.socketPath, await gateAfter(READY));
    try {
      const r = await request(`${p.url}/api/tx/${T}`);
      expect([r.status, r.body]).toEqual([200, JSON.stringify({ from: 'rbitcoin' })]);
      expect(s.seen).toEqual([`GET /tx/${T}`]);
    } finally { await p.stop(); await s.stop(); }
  });

  test('without a socket the gate is not consulted (electrs is the upstream)', async () => {
    const electrs = http.createServer((_req, res) => { res.writeHead(200); res.end('electrs'); });
    await listen(electrs, 0);
    const limiter = new EsploraProxyLimiter(limits().classes);
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(`http://127.0.0.1:${(electrs.address() as AddressInfo).port}`, () => undefined, null, limits(), limiter, '', await gateAfter(NOT_READY)));
    const server = http.createServer(app);
    await listen(server, 0);
    try {
      const r = await request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tx/${T}`);
      expect([r.status, r.body]).toEqual([200, 'electrs']);
    } finally { await close(server); await close(electrs); }
  });
});

describe('the backend\'s own Esplora calls while rbitcoin is not ready', () => {
  const saved = { socket: config.ESPLORA.UNIX_SOCKET_PATH, url: config.ESPLORA.REST_API_URL, fallback: config.ESPLORA.FALLBACK };
  afterEach(() => {
    config.ESPLORA.UNIX_SOCKET_PATH = saved.socket;
    config.ESPLORA.REST_API_URL = saved.url;
    config.ESPLORA.FALLBACK = saved.fallback;
    setEsploraReadiness(undefined);
  });

  function api(socketPath: string): ElectrsApi {
    config.ESPLORA.UNIX_SOCKET_PATH = socketPath;
    config.ESPLORA.REST_API_URL = 'http://127.0.0.1:9';
    config.ESPLORA.FALLBACK = [];
    return new ElectrsApi();
  }
  const failures = (a: ElectrsApi): number => (a as unknown as { failoverRouter: { activeHost: { failures: number } } }).failoverRouter.activeHost.failures;

  test('esplora-api (mempool sync, lookups) refuses with EsploraNotReadyError, asks nothing and counts no host failure', async () => {
    const s = await esploraSocket();
    try {
      const a = api(s.socketPath);
      setEsploraReadiness(await gateAfter(NOT_READY));
      await expect(a.$getRawMempool()).rejects.toBeInstanceOf(EsploraNotReadyError);
      await expect(a.$getAddress('bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel')).rejects.toThrow('upstream not ready');
      expect(s.seen).toEqual([]);
      expect(failures(a)).toBe(0);
      setEsploraReadiness(await gateAfter(READY));
      expect(await a.$getAddress('bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel')).toEqual({ from: 'rbitcoin' });
      expect(s.seen).toEqual(['GET /address/bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel']);
    } finally { await s.stop(); }
  });

  test('esploraFetch (OTS poller, broadcast log) refuses Esplora URLs and leaves other hosts alone', async () => {
    const s = await esploraSocket();
    const other = jest.fn(async () => new Response('calendar'));
    try {
      const f = makeEsploraFetch({ baseUrl: 'http://127.0.0.1:3000', socketPath: s.socketPath }, other as unknown as typeof fetch);
      setEsploraReadiness(await gateAfter(NOT_READY));
      await expect(f(`http://127.0.0.1:3000/tx/${T}`)).rejects.toBeInstanceOf(EsploraNotReadyError);
      expect(await (await f('https://a.pool.opentimestamps.org/timestamp/00')).text()).toBe('calendar');
      expect(s.seen).toEqual([]);
      setEsploraReadiness(await gateAfter(READY));
      expect(await (await f(`http://127.0.0.1:3000/tx/${T}`)).json()).toEqual({ from: 'rbitcoin' });
    } finally { await s.stop(); }
  });

  test('a visitor route that calls Esplora itself answers 503 "upstream not ready" and takes no slot', async () => {
    setEsploraReadiness(await gateAfter(NOT_READY));
    const limiter = new EsploraProxyLimiter(limits().classes);
    const handler = jest.fn((_req: express.Request, res: express.Response) => { res.send('block'); });
    const app = express();
    app.get('/api/v1/block/:hash', esploraVisitorSlot('block', limiter), handler);
    const server = http.createServer(app);
    await listen(server, 0);
    try {
      const r = await request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/block/${T}`);
      expect([r.status, r.body, r.headers['retry-after']]).toEqual([503, 'upstream not ready', '15']);
      expect(handler).not.toHaveBeenCalled();
      expect(limiter.statsLine()).toMatch(/block active=0 waiting=0 granted=0 /);
    } finally { await close(server); }
  });
});

describe('rbitcoin restarts: the socket is gone before /readyz says so', () => {
  const GATE_LINE = 'Esplora upstream not ready, gating Esplora requests: no server on the socket (ENOENT)';
  const errs = (): string[] => (logger.err as jest.Mock).mock.calls.map((c) => c[0]);
  const saved = { socket: config.ESPLORA.UNIX_SOCKET_PATH, url: config.ESPLORA.REST_API_URL, fallback: config.ESPLORA.FALLBACK };
  beforeEach(() => { (logger.err as jest.Mock).mockClear(); });
  afterEach(() => {
    config.ESPLORA.UNIX_SOCKET_PATH = saved.socket;
    config.ESPLORA.REST_API_URL = saved.url;
    config.ESPLORA.FALLBACK = saved.fallback;
    setEsploraReadiness(undefined);
  });

  test('closeOnSocketGone closes the gate on ENOENT and ECONNREFUSED with one line, leaves it open on any other error, and the next "ok" opens it', async () => {
    const f = readyzFetch([READY, READY]);
    const g = new RbitcoinReadiness(DEFAULT_READYZ_URL, f.fetchFn);
    await g.poll();
    expect(g.closeOnSocketGone(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toBe(false);
    expect(g.closeOnSocketGone(new Error('upstream timeout after 15000 ms'))).toBe(false);
    expect(g.isReady()).toBe(true);
    expect(g.closeOnSocketGone(Object.assign(new Error('connect ENOENT /run/rbitcoin/esplora.sock'), { code: 'ENOENT' }))).toBe(true);
    expect(g.closeOnSocketGone(Object.assign(new Error('connect ECONNREFUSED /run/rbitcoin/esplora.sock'), { code: 'ECONNREFUSED' }))).toBe(true);
    expect([g.isReady(), g.why()]).toEqual([false, 'no server on the socket (ECONNREFUSED)']);
    expect(warnings()).toEqual([GATE_LINE]);
    await g.poll();
    expect(g.isReady()).toBe(true);
    expect(notices()).toEqual([`Esplora upstream ready (${DEFAULT_READYZ_URL})`, `Esplora upstream ready (${DEFAULT_READYZ_URL})`]);
  });

  test('the proxy: requests after the socket vanished answer 503 "upstream not ready", the gate closes, one line in the log', async () => {
    const s = await esploraSocket();
    const gate = await gateAfter(READY);
    const limiter = new EsploraProxyLimiter(limits().classes);
    const app = express();
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:9', () => undefined, s.socketPath, limits(), limiter, '', gate));
    const server = http.createServer(app);
    await listen(server, 0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    try {
      await s.stop();
      // Concurrent, as the mempool sync and visitors ask at once: all of them
      // can be on their way to the socket before the first error closes the gate.
      const rs = await Promise.all([`/tx/${T}`, '/address/bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel', '/block-height/1', `/tx/${T}/status`].map((r) => request(url + r)));
      expect(rs.map((r) => [r.status, r.body, r.headers['retry-after']])).toEqual(Array(4).fill([503, 'upstream not ready', '15']));
      const later = await request(`${url}/tx/${T}`);
      expect([later.status, later.body]).toEqual([503, 'upstream not ready']);
      expect(gate.isReady()).toBe(false);
      expect(warnings()).toEqual([GATE_LINE]);
      expect(errs()).toEqual([]);
    } finally { await close(server); }
  });

  test('esplora-api: calls after the socket vanished fail with EsploraNotReadyError, no host failure, one line in the log', async () => {
    const s = await esploraSocket();
    config.ESPLORA.UNIX_SOCKET_PATH = s.socketPath;
    config.ESPLORA.REST_API_URL = 'http://127.0.0.1:9';
    config.ESPLORA.FALLBACK = [];
    const a = new ElectrsApi();
    const gate = await gateAfter(READY);
    setEsploraReadiness(gate);
    await s.stop();
    const results = await Promise.allSettled([a.$getRawMempool(), a.$getAddress('bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel'), a.$getRawMempool()]);
    expect(results.map((r) => r.status === 'rejected' && r.reason instanceof EsploraNotReadyError)).toEqual([true, true, true]);
    await expect(a.$getRawMempool()).rejects.toBeInstanceOf(EsploraNotReadyError);
    expect(gate.isReady()).toBe(false);
    expect((a as unknown as { failoverRouter: { activeHost: { failures: number } } }).failoverRouter.activeHost.failures).toBe(0);
    expect(warnings()).toEqual([GATE_LINE]);
    expect(errs()).toEqual([]);
  });

  test('esploraFetch: a request after the socket vanished fails with EsploraNotReadyError and closes the gate', async () => {
    const s = await esploraSocket();
    const gate = await gateAfter(READY);
    setEsploraReadiness(gate);
    const f = makeEsploraFetch({ baseUrl: 'http://127.0.0.1:3000', socketPath: s.socketPath });
    await s.stop();
    await expect(f(`http://127.0.0.1:3000/tx/${T}`)).rejects.toBeInstanceOf(EsploraNotReadyError);
    await expect(f(`http://127.0.0.1:3000/tx/${T}`)).rejects.toBeInstanceOf(EsploraNotReadyError);
    expect(gate.isReady()).toBe(false);
    expect(warnings()).toEqual([GATE_LINE]);
  });
});
