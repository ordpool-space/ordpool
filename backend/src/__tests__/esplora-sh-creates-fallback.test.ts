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
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: jest.fn((tx: unknown) => tx) }));
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: {}, bitcoinCoreApi: {} }));

import config from '../config';
import logger from '../logger';
import { createElectrsProxyMiddleware } from '../electrs-proxy-middleware';
import ElectrsApi from '../api/bitcoin/esplora-api';
import { esploraReadiness, EsploraNotReadyError, RbitcoinReadiness, READYZ_POLL_MS, setEsploraReadiness } from '../api/_ordpool/rbitcoin-readiness';

/**
 * rbitcoin's refusal of an unpaged scripthash join above `--max-sh-creates`.
 * Source: rbitcoin `ordpool-patched` ef5cb3d, `crates/rbitcoin-store/src/error.rs:103-106`
 * (Display of `StoreError::ShCreatesCap`), answered as 503 text/plain by
 * `store_err` in `crates/rbitcoin-esplora/src/server.rs:2398-2400`. The counts
 * are the ones measured for 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa over the
 * rbitcoin socket on 2026-12-09.
 */
const CAP_REFUSAL = 'scripthash join exceeds --max-sh-creates (67803 creates, cap 10000)';
/** rbitcoin's 503 while a reorg holds the pool (`esplora_http_journey.rs:1923`). */
const OTHER_503 = 'chain view moved';
/**
 * rbitcoin's other refusals that electrs answers instead, verbatim from rbitcoin
 * `largeaddr/totals-fold` 6381380df, `crates/rbitcoin-store/src/error.rs`:
 * `SH_TOTALS_SEEDING`, and `SH_SPEND_REFUSAL_PREFIX` with the causes of
 * `ShSpendRefusal::Building` and `ShSpendRefusal::PageBudget`.
 */
const SEEDING = 'scripthash totals not yet kept, seeding';
const BUILDING = 'scripthash spend index: building';
const PAGE_BUDGET = 'scripthash spend index: page read budget exceeded';
/** rbitcoin's `ShSpendRefusal::ViewAhead` refusal: transient, it passes through. */
const VIEW_AHEAD = 'scripthash spend index: view too far ahead';
const ADDRESS = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const ELECTRS_BODY = JSON.stringify({ address: ADDRESS, chain_stats: { tx_count: 1 } });

type Seen = { url: string };
type Answer = { status: number, body: string };

function listen(server: http.Server, where: string | number): Promise<void> {
  // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
  return new Promise((r) => typeof where === 'string' ? server.listen(where, () => r()) : server.listen(where, '127.0.0.1', () => r()));
}

function esplora(answer: Answer): { server: http.Server, seen: Seen[] } {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url || '' });
    res.writeHead(answer.status, { 'content-type': answer.status === 200 ? 'application/json' : 'text/plain; charset=utf-8' });
    res.end(answer.body);
  });
  return { server, seen };
}

function close(server: http.Server): Promise<void> {
  return new Promise((r) => server.close(() => r()));
}

function get(url: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

/** rbitcoin on a unix socket and electrs on TCP, each with a fixed answer. */
async function stack(socketAnswer: Answer, electrsAnswer: Answer): Promise<{ socketPath: string, electrsUrl: string, rbitcoin: Seen[], electrs: Seen[], stopRbitcoin: () => Promise<void>, stop: () => Promise<void> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-cap-'));
  const socketPath = path.join(dir, 'esplora.sock');
  const rb = esplora(socketAnswer);
  const el = esplora(electrsAnswer);
  await listen(rb.server, socketPath);
  await listen(el.server, 0);
  const electrsUrl = `http://127.0.0.1:${(el.server.address() as AddressInfo).port}`;
  return {
    socketPath, electrsUrl, rbitcoin: rb.seen, electrs: el.seen,
    stopRbitcoin: () => close(rb.server),
    stop: async () => { await close(rb.server); await close(el.server); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** The proxy with `fallbackUrl` as ESPLORA.SH_CREATES_FALLBACK_URL (electrs by default; '' for none). */
async function viaProxy(electrsUrl: string, socketPath: string | null, route: string, fallbackUrl: string = electrsUrl): Promise<Answer> {
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(electrsUrl, () => undefined, socketPath, undefined, undefined, fallbackUrl));
  const server = http.createServer(app);
  await listen(server, 0);
  try {
    return await get(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${route}`);
  } finally {
    await close(server);
  }
}

const savedEsplora = { ...config.ESPLORA };
beforeEach(async () => {
  // rbitcoin answers "ok" on /readyz: the refusals below come from a server that is ready (rbitcoin-readiness.ts).
  const open = new RbitcoinReadiness('http://127.0.0.1:9/readyz', async () => new Response('ok\n'));
  await open.poll();
  setEsploraReadiness(open);
  (logger.warn as jest.Mock).mockClear();
});
afterEach(() => {
  Object.assign(config.ESPLORA, savedEsplora);
  setEsploraReadiness(undefined);
});

describe('electrs proxy: rbitcoin max-sh-creates refusal', () => {
  test.each(['/address/' + ADDRESS, '/address/' + ADDRESS + '/utxo', '/address/' + ADDRESS + '/txs'])('%s refused by the socket is answered by electrs', async (route) => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 200, body: ELECTRS_BODY });
      expect(s.rbitcoin).toEqual([{ url: route }]);
      expect(s.electrs).toEqual([{ url: route }]);
      expect((logger.warn as jest.Mock).mock.calls.flat().join('\n')).toMatch(new RegExp(`answered by electrs \\(proxy\\) #\\d+: GET ${route.replace(/\//g, '\\/')}$`));
    } finally { await s.stop(); }
  });

  test.each([SEEDING, BUILDING, PAGE_BUDGET])('the refusal "%s" from the socket is answered by electrs', async (refusal) => {
    const s = await stack({ status: 503, body: refusal }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, '/address/' + ADDRESS)).toEqual({ status: 200, body: ELECTRS_BODY });
      expect(s.rbitcoin).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(s.electrs).toEqual([{ url: '/address/' + ADDRESS }]);
    } finally { await s.stop(); }
  });

  test('the transient "view too far ahead" refusal passes through and electrs is not asked', async () => {
    const s = await stack({ status: 503, body: VIEW_AHEAD }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, '/address/' + ADDRESS)).toEqual({ status: 503, body: VIEW_AHEAD });
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  test('another 503 from the socket passes through and electrs is not asked', async () => {
    const s = await stack({ status: 503, body: OTHER_503 }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, '/address/' + ADDRESS)).toEqual({ status: 503, body: OTHER_503 });
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  test('a refusal on a non-address route passes through', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    const route = '/tx/' + 'a'.repeat(64);
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 503, body: CAP_REFUSAL });
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  // electrs reads only `after_txid` and `max_txs` on the history routes
  // (ordpool-electrs 28118ac, src/rest.rs:939-946); it would answer a paged
  // request with a different page in a different order and status 200.
  test.each([
    '/address/' + ADDRESS + '/txs?order=asc',
    '/address/' + ADDRESS + '/txs?limit=100',
    '/address/' + ADDRESS + '/txs/chain/' + 'a'.repeat(64) + '?order=desc&limit=50',
  ])('%s refused by the socket passes through, electrs is not asked', async (route) => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 503, body: CAP_REFUSAL });
      expect(s.rbitcoin).toEqual([{ url: route }]);
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  // The balance history of an address page asks for the longest summary. electrs
  // answers up to 5000 rows by itself (ordpool-electrs src/config.rs,
  // --rest-default-max-address-summary-txs), so it gets the request without `limit`.
  // It reads the cursor from the path alone (src/rest.rs, `last_seen_txid`).
  // rbitcoin gets the first of the parts (address-summary-parts.ts).
  test.each([
    ['/address/' + ADDRESS + '/txs/summary?limit=5000', '/address/' + ADDRESS + '/txs/summary?limit=1000', '/address/' + ADDRESS + '/txs/summary'],
    ['/address/' + ADDRESS + '/txs/summary?limit=5000&after_txid=' + 'a'.repeat(64), '/address/' + ADDRESS + '/txs/summary?limit=1000&after_txid=' + 'a'.repeat(64), '/address/' + ADDRESS + '/txs/summary/' + 'a'.repeat(64)],
    ['/address/' + ADDRESS + '/txs/summary/' + 'a'.repeat(64) + '?limit=5000', '/address/' + ADDRESS + '/txs/summary/' + 'a'.repeat(64) + '?limit=5000', '/address/' + ADDRESS + '/txs/summary/' + 'a'.repeat(64)],
    ['/scripthash/' + 'b'.repeat(64) + '/txs/summary?limit=5000', '/scripthash/' + 'b'.repeat(64) + '/txs/summary?limit=1000', '/scripthash/' + 'b'.repeat(64) + '/txs/summary'],
  ])('%s refused by the socket is answered by electrs, which sees no limit', async (route, atRbitcoin, atElectrs) => {
    const s = await stack({ status: 503, body: PAGE_BUDGET }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 200, body: ELECTRS_BODY });
      expect(s.rbitcoin).toEqual([{ url: atRbitcoin }]);
      expect(s.electrs).toEqual([{ url: atElectrs }]);
    } finally { await s.stop(); }
  });

  test.each([
    '/address/' + ADDRESS + '/txs/summary?limit=100',
    '/address/' + ADDRESS + '/txs/summary?limit=5000&order=asc',
  ])('%s refused by the socket passes through: electrs would answer other rows', async (route) => {
    const s = await stack({ status: 503, body: PAGE_BUDGET }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 503, body: PAGE_BUDGET });
      expect(s.rbitcoin).toEqual([{ url: route }]);
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  // The cursor becomes a path segment for electrs, so nothing but one txid may
  // get there; electrs would read anything else as "no cursor" and answer the
  // first page again. The values are written as a client sends them, percent-encoded.
  test.each([
    ['empty', 'after_txid='],
    ['given twice', `after_txid=${'a'.repeat(64)}&after_txid=${'b'.repeat(64)}`],
    ['given twice, the same', `after_txid=${'a'.repeat(64)}&after_txid=${'a'.repeat(64)}`],
    ['63 digits', `after_txid=${'a'.repeat(63)}`],
    ['65 digits', `after_txid=${'a'.repeat(65)}`],
    ['64 characters, one no hex digit', `after_txid=${'a'.repeat(63)}g`],
    ['a line break behind the txid', `after_txid=${'a'.repeat(64)}%0a`],
    ['a path up', 'after_txid=../../../internal/txs'],
    ['a path up, encoded', 'after_txid=..%2F..%2Futxo'],
    ['a slash behind the txid, encoded', `after_txid=${'a'.repeat(64)}%2F..%2Futxo`],
    ['a query behind the txid, encoded', `after_txid=${'a'.repeat(64)}%3Fmax_txs%3D1`],
  ])('a summary cursor that is not one txid (%s) keeps the refusal, electrs is not asked', async (_case, cursor) => {
    for (const query of [cursor, `limit=5000&${cursor}`]) {
      const s = await stack({ status: 503, body: PAGE_BUDGET }, { status: 200, body: ELECTRS_BODY });
      const route = `/address/${ADDRESS}/txs/summary?${query}`;
      try {
        expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 503, body: PAGE_BUDGET });
        expect(s.rbitcoin).toEqual([{ url: route }]);
        expect(s.electrs).toEqual([]);
      } finally { await s.stop(); }
    }
  });

  test('a summary cursor in the path and in the query keeps the refusal, electrs is not asked', async () => {
    const s = await stack({ status: 503, body: PAGE_BUDGET }, { status: 200, body: ELECTRS_BODY });
    const route = `/address/${ADDRESS}/txs/summary/${'a'.repeat(64)}?limit=5000&after_txid=${'b'.repeat(64)}`;
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route)).toEqual({ status: 503, body: PAGE_BUDGET });
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  test.each(['ab', `${'a'.repeat(64)}g`, '..%2Futxo'])('a summary path cursor that is no txid (%s) is 404 and reaches neither server', async (segment) => {
    const s = await stack({ status: 503, body: PAGE_BUDGET }, { status: 200, body: ELECTRS_BODY });
    try {
      expect((await viaProxy(s.electrsUrl, s.socketPath, `/address/${ADDRESS}/txs/summary/${segment}?limit=5000`)).status).toBe(404);
      expect([s.rbitcoin, s.electrs]).toEqual([[], []]);
    } finally { await s.stop(); }
  });

  test('a malformed order is dropped before the socket, so the refusal still falls back to electrs', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    const route = '/address/' + ADDRESS + '/txs';
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, route + '?order=ASC')).toEqual({ status: 200, body: ELECTRS_BODY });
      expect(s.rbitcoin).toEqual([{ url: route }]);
      expect(s.electrs).toEqual([{ url: route }]);
    } finally { await s.stop(); }
  });

  test('without a fallback configured the refusal reaches the client as it is, electrs is not asked', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    try {
      expect(await viaProxy(s.electrsUrl, s.socketPath, '/address/' + ADDRESS, '')).toEqual({ status: 503, body: CAP_REFUSAL });
      expect(s.rbitcoin).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); }
  });

  test('without a socket nothing falls back: the TCP answer is final', async () => {
    const s = await stack({ status: 200, body: 'never' }, { status: 503, body: CAP_REFUSAL });
    try {
      expect(await viaProxy(s.electrsUrl, null, '/address/' + ADDRESS)).toEqual({ status: 503, body: CAP_REFUSAL });
      expect(s.electrs).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(s.rbitcoin).toEqual([]);
    } finally { await s.stop(); }
  });
});

describe('esplora-api: rbitcoin max-sh-creates refusal', () => {
  /** ElectrsApi with `fallbackUrl` as ESPLORA.SH_CREATES_FALLBACK_URL (electrs by default; '' for none). */
  function api(socketPath: string | null, electrsUrl: string, fallbackUrl: string = electrsUrl): ElectrsApi {
    config.ESPLORA.UNIX_SOCKET_PATH = socketPath;
    config.ESPLORA.REST_API_URL = electrsUrl;
    config.ESPLORA.SH_CREATES_FALLBACK_URL = fallbackUrl;
    config.ESPLORA.FALLBACK = [];
    return new ElectrsApi();
  }
  const failures = (a: ElectrsApi): number => (a as unknown as { failoverRouter: { activeHost: { failures: number } } }).failoverRouter.activeHost.failures;

  test('$getAddress refused by the socket is answered by electrs, and is no host failure', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    try {
      const a = api(s.socketPath, s.electrsUrl);
      expect(await a.$getAddress(ADDRESS)).toEqual(JSON.parse(ELECTRS_BODY));
      expect(s.electrs).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(failures(a)).toBe(0);
      const warnings = (logger.warn as jest.Mock).mock.calls.flat().join('\n');
      expect(warnings).toMatch(new RegExp(`answered by electrs \\(esplora-api\\) #\\d+: GET /address/${ADDRESS}$`));
      expect(warnings).not.toContain('esplora request failed');
    } finally { await s.stop(); }
  });

  test.each([SEEDING, BUILDING, PAGE_BUDGET])('$getAddress refused with "%s" is answered by electrs, and is no host failure', async (refusal) => {
    const s = await stack({ status: 503, body: refusal }, { status: 200, body: ELECTRS_BODY });
    try {
      const a = api(s.socketPath, s.electrsUrl);
      expect(await a.$getAddress(ADDRESS)).toEqual(JSON.parse(ELECTRS_BODY));
      expect(s.electrs).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(failures(a)).toBe(0);
    } finally { await s.stop(); }
  });

  test('without a fallback configured the refusal is thrown as it is, electrs is not asked, and it is no host failure', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    try {
      const a = api(s.socketPath, s.electrsUrl, '');
      await expect(a.$getAddress(ADDRESS)).rejects.toMatchObject({ response: { status: 503, data: CAP_REFUSAL } });
      expect(s.electrs).toEqual([]);
      expect(failures(a)).toBe(0);
    } finally { await s.stop(); }
  });

  test('the fallback goes to SH_CREATES_FALLBACK_URL, not to REST_API_URL', async () => {
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });
    const other = await stack({ status: 200, body: 'never' }, { status: 200, body: JSON.stringify({ address: ADDRESS, from: 'fallback' }) });
    try {
      const a = api(s.socketPath, s.electrsUrl, other.electrsUrl + '/');
      expect(await a.$getAddress(ADDRESS)).toEqual({ address: ADDRESS, from: 'fallback' });
      expect([s.electrs, other.electrs]).toEqual([[], [{ url: '/address/' + ADDRESS }]]);
      const viaPx = await viaProxy(s.electrsUrl, s.socketPath, '/address/' + ADDRESS, other.electrsUrl);
      expect(viaPx).toEqual({ status: 200, body: JSON.stringify({ address: ADDRESS, from: 'fallback' }) });
      expect(s.electrs).toEqual([]);
    } finally { await s.stop(); await other.stop(); }
  });

  test('another 503 from the socket is thrown and counted as a failure, electrs is not asked', async () => {
    const s = await stack({ status: 503, body: OTHER_503 }, { status: 200, body: ELECTRS_BODY });
    try {
      const a = api(s.socketPath, s.electrsUrl);
      await expect(a.$getAddressUtxos(ADDRESS)).rejects.toMatchObject({ response: { status: 503, data: OTHER_503 } });
      expect(s.electrs).toEqual([]);
      expect(failures(a)).toBe(1);
    } finally { await s.stop(); }
  });

  test('without a socket the refusal from TCP is thrown, nothing falls back', async () => {
    const s = await stack({ status: 200, body: 'never' }, { status: 503, body: CAP_REFUSAL });
    try {
      const a = api(null, s.electrsUrl);
      await expect(a.$getAddress(ADDRESS)).rejects.toMatchObject({ response: { status: 503, data: CAP_REFUSAL } });
      expect(s.electrs).toEqual([{ url: '/address/' + ADDRESS }]);
      expect(s.rbitcoin).toEqual([]);
    } finally { await s.stop(); }
  });
});

describe('the fallback around a restart of rbitcoin, with the production gate', () => {
  /** Wait until `cond` holds, by event-loop turns, which the fake timers leave alone. */
  async function settle(cond: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 20_000 && !cond(); i++) { await new Promise((r) => setImmediate(r)); }
    if (!cond()) { throw new Error(`not reached: ${what}`); }
  }

  afterEach(() => { jest.useRealTimers(); });

  test('closed until rbitcoin is ready, closed again while its socket is gone, and each time the next "ok" brings electrs\' answer back', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'Date', 'hrtime', 'performance'] });
    const route = '/address/' + ADDRESS;
    const readyz: Answer = { status: 503, body: 'not ready: mempool not yet checked against the peer\n' };
    let polls = 0;
    const health = http.createServer((_req, res) => { polls++; res.writeHead(readyz.status); res.end(readyz.body); });
    await listen(health, 0);
    const s = await stack({ status: 503, body: CAP_REFUSAL }, { status: 200, body: ELECTRS_BODY });

    // As index.ts: the gate comes from the configuration, is started once, and nothing else touches it.
    config.ESPLORA.UNIX_SOCKET_PATH = s.socketPath;
    config.ESPLORA.REST_API_URL = s.electrsUrl;
    config.ESPLORA.SH_CREATES_FALLBACK_URL = s.electrsUrl;
    config.ESPLORA.FALLBACK = [];
    config.ESPLORA.READYZ_URL = `http://127.0.0.1:${(health.address() as AddressInfo).port}/readyz`;
    setEsploraReadiness(undefined);
    const gate = esploraReadiness();
    if (!gate) { throw new Error('no gate although a socket is configured'); }
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(s.electrsUrl, () => undefined));
    const server = http.createServer(app);
    await listen(server, 0);
    const visitor = (): Promise<Answer> => get(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${route}`);
    const backend = new ElectrsApi();
    const nextPoll = async (): Promise<void> => {
      const before = polls;
      // One step only: the poll it starts has a time limit of its own on the same clock.
      jest.advanceTimersByTime(READYZ_POLL_MS);
      await settle(() => polls > before, 'the next poll');
    };
    const closed = async (): Promise<void> => {
      expect(await visitor()).toEqual({ status: 503, body: 'upstream not ready' });
      await expect(backend.$getAddress(ADDRESS)).rejects.toBeInstanceOf(EsploraNotReadyError);
    };
    const answeredByElectrs = async (): Promise<void> => {
      s.electrs.length = 0;
      expect(await visitor()).toEqual({ status: 200, body: ELECTRS_BODY });
      expect(await backend.$getAddress(ADDRESS)).toEqual(JSON.parse(ELECTRS_BODY));
      expect(s.electrs).toEqual([{ url: route }, { url: route }]);
    };
    let rbitcoinBack: http.Server | null = null;
    try {
      gate.start();
      await settle(() => gate.why().startsWith('not ready'), 'the first answer');
      await closed();
      expect([s.rbitcoin, s.electrs]).toEqual([[], []]);

      Object.assign(readyz, { status: 200, body: 'ok\n' });
      await nextPoll();
      await settle(() => gate.isReady(), 'the gate open');
      await answeredByElectrs();

      await s.stopRbitcoin();
      await closed();
      expect(gate.isReady()).toBe(false);

      rbitcoinBack = esplora({ status: 503, body: CAP_REFUSAL }).server;
      await listen(rbitcoinBack, s.socketPath);
      await nextPoll();
      await settle(() => gate.isReady(), 'the gate open again');
      await answeredByElectrs();
    } finally {
      gate.stop();
      await close(server);
      await close(health);
      if (rbitcoinBack) { await close(rbitcoinBack); }
      await s.stop();
    }
  });
});
