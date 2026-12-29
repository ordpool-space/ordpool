/**
 * @test-kind unit
 * Real:   the Esplora proxy with its public routes, over real sockets
 * Faked:  both Esplora servers. The rows have the shape of `/txs/summary`; paging, 422 and the refusals are rbitcoin's (sh-creates-fallback.ts). The same against the real server: frontend/e2e/regtest/address-summary-fallback.e2e.spec.ts
 * Proves: a history at its full length is read in parts, one after the other, and leaves the proxy as one list, or not at all
 */
jest.mock('../logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn(), tags: {} },
}));

import express from 'express';
import * as fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { fullSummaryRequest } from '../api/_ordpool/address-summary-parts';
import { RbitcoinReadiness, setEsploraReadiness } from '../api/_ordpool/rbitcoin-readiness';
import { createElectrsProxyMiddleware, SUMMARY_MOVED } from '../electrs-proxy-middleware';

const SUMMARY = '/address/bc1qxyz/txs/summary';
const REFUSAL = 'scripthash spend index: page read budget exceeded';
const NOT_FOUND = 'after_txid not found';
const ELECTRS_ROWS = JSON.stringify([{ txid: 'e'.repeat(64), value: 1, height: 1, time: 1 }]);

interface Row { txid: string; value: number; height: number; time: number }
type Answer = { status: number; body: string; headers?: http.OutgoingHttpHeaders };

/** `count` rows, newest first, three to a block. */
function history(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => {
    const n = count - i;
    return { txid: n.toString(16).padStart(64, '0'), value: n, height: Math.ceil(n / 3), time: 1_600_000_000 + n };
  });
}

/** What rbitcoin answers for a page of `rows`. */
function page(rows: Row[], url: string): Answer {
  const params = new URL(url, 'http://x').searchParams;
  const after = params.get('after_txid');
  const at = after === null ? 0 : rows.findIndex((r) => r.txid === after) + 1;
  if (after !== null && at === 0) { return { status: 422, body: NOT_FOUND }; }
  return { status: 200, body: JSON.stringify(rows.slice(at, at + Number(params.get('limit') ?? 25))) };
}

let folder: string;
let running: http.Server[];

beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-'));
  running = [];
  const open = new RbitcoinReadiness('http://127.0.0.1:9/readyz', async () => new Response('ok\n'));
  await open.poll();
  setEsploraReadiness(open);
});

afterEach(async () => {
  for (const s of running) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  setEsploraReadiness(undefined);
  fs.rmSync(folder, { recursive: true, force: true });
});

async function serve(handler: http.RequestListener, where: string | number): Promise<http.Server> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => typeof where === 'string' ? server.listen(where, () => r()) : server.listen(where, '127.0.0.1', () => r()));
  running.push(server);
  return server;
}

const urlOf = (server: http.Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The proxy in front of an rbitcoin that answers with `rbitcoin(url, nth)`. */
async function stack(rbitcoin: (url: string, nth: number) => Answer, hasFallback = true): Promise<{ api: string; asked: string[]; electrs: string[]; atOnce: () => number; headers: http.IncomingHttpHeaders[] }> {
  const asked: string[] = [];
  const electrs: string[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  let open = 0;
  let most = 0;
  const socketPath = path.join(folder, 'esplora.sock');
  await serve((req, res) => {
    const url = req.url ?? '';
    asked.push(url);
    headers.push(req.headers);
    most = Math.max(most, ++open);
    const { status, body, headers: extra } = rbitcoin(url, asked.length);
    setTimeout(() => {
      open--;
      res.writeHead(status, { 'content-type': status === 200 ? 'application/json' : 'text/plain; charset=utf-8', ...extra });
      res.end(body);
    }, 5);
  }, socketPath);
  const el = await serve((req, res) => {
    electrs.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/json' }).end(ELECTRS_ROWS);
  }, 0);
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(urlOf(el), () => undefined, socketPath, undefined, undefined, hasFallback ? urlOf(el) : ''));
  return { api: `${urlOf(await serve(app, 0))}/api`, asked, electrs, atOnce: () => most, headers };
}

const part = (after?: Row): string => `${SUMMARY}?limit=1000${after ? `&after_txid=${after.txid}` : ''}`;

describe('the full history summary, read in parts', () => {
  test.each([
    ['no transaction', 0, 1],
    ['less than one part', 7, 1],
    ['exactly one part', 1000, 2],
    ['one row more than a part', 1001, 2],
    ['exactly the full length', 5000, 5],
    ['more than the full length', 5002, 5],
  ])('%s: the same rows as one page of 5000', async (_case, count, parts) => {
    const rows = history(count);
    const s = await stack((url) => page(rows, url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(rows.slice(0, 5000));
    expect(s.asked).toEqual(Array.from({ length: parts }, (_, i) => part(i ? rows[i * 1000 - 1] : undefined)));
    expect(s.atOnce()).toBe(1);
    expect(s.electrs).toEqual([]);
  });

  test('a cursor from the visitor is where the first part starts', async () => {
    const rows = history(6500);
    const s = await stack((url) => page(rows, url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000&after_txid=${rows[4999].txid}`);
    expect(await res.json()).toEqual(rows.slice(5000));
    expect(s.asked).toEqual([part(rows[4999]), part(rows[5999])]);
  });

  test.each([1, 2, 5])('refused in part %i: the whole history comes from electrs, no row of rbitcoin is sent', async (refused) => {
    const rows = history(5000);
    const s = await stack((url, nth) => nth === refused ? { status: 503, body: REFUSAL } : page(rows, url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`);
    expect([res.status, await res.text()]).toEqual([200, ELECTRS_ROWS]);
    expect(s.asked.length).toBe(refused);
    expect(s.electrs).toEqual([SUMMARY]);
  });

  test('refused without a fallback: the refusal is the answer', async () => {
    const rows = history(5000);
    const s = await stack((url, nth) => nth === 3 ? { status: 503, body: REFUSAL } : page(rows, url), false);
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`);
    expect([res.status, await res.text()]).toEqual([503, REFUSAL]);
    expect(s.electrs).toEqual([]);
  });

  test.each([[503, 'chain view moved'], [400, 'bad request'], [500, 'boom']])('any other error in a part (%i) is the answer, electrs is not asked', async (status, body) => {
    const rows = history(5000);
    const s = await stack((url, nth) => nth === 2 ? { status, body } : page(rows, url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`);
    expect([res.status, await res.text()]).toEqual([status, body]);
    expect([s.asked.length, s.electrs]).toEqual([2, []]);
  });

  test('a new block between two parts leaves the history as it was at the first part', async () => {
    const rows = history(2500);
    const newer: Row = { txid: 'f'.repeat(64), value: 9, height: 900, time: 1_700_000_000 };
    const s = await stack((url, nth) => page(nth === 1 ? rows : [newer, ...rows], url));
    expect(await (await fetch(`${s.api}${SUMMARY}?limit=5000`)).json()).toEqual(rows);
    expect(s.asked.length).toBe(3);
  });

  test('the last transaction of a part is gone after a reorg: read once more from the start', async () => {
    const before = history(2500);
    const after = before.filter((_, i) => i !== 999);
    const s = await stack((url, nth) => page(nth === 1 ? before : after, url));
    expect(await (await fetch(`${s.api}${SUMMARY}?limit=5000`)).json()).toEqual(after);
    expect(s.asked).toEqual([part(), part(before[999]), part(), part(after[999]), part(after[1999])]);
  });

  test('a transaction mined again further down is not listed twice: read once more from the start', async () => {
    const before = history(2500);
    // The first row is now below the end of the first part.
    const after = [...before.slice(1, 1500), before[0], ...before.slice(1500)];
    const s = await stack((url, nth) => page(nth === 1 ? before : after, url));
    expect(await (await fetch(`${s.api}${SUMMARY}?limit=5000`)).json()).toEqual(after);
  });

  test('moved twice: an error with Retry-After, neither a short history nor electrs', async () => {
    const rows = history(2500);
    const s = await stack((url) => url.includes('after_txid') ? { status: 422, body: NOT_FOUND } : page(rows, url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`);
    expect([res.status, await res.text()]).toEqual([503, SUMMARY_MOVED]);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect([s.asked.length, s.electrs]).toEqual([4, []]);
  });

  test('a cursor of the visitor that is gone is the visitor\'s 422, asked once', async () => {
    const s = await stack((url) => page(history(10), url));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000&after_txid=${'9'.repeat(64)}`);
    expect([res.status, await res.text()]).toEqual([422, NOT_FOUND]);
    expect(s.asked.length).toBe(1);
  });

  test.each(['{"error":1}', '[{"value":1}]', '[{"txid":'])('a part that is no list of transactions (%s) is 502', async (body) => {
    const rows = history(5000);
    const s = await stack((url, nth) => nth === 2 ? { status: 200, body } : page(rows, url));
    expect((await fetch(`${s.api}${SUMMARY}?limit=5000`)).status).toBe(502);
    expect(s.electrs).toEqual([]);
  });

  test('the answer carries the length of the whole list and no validator of a part; a part is asked for whole and uncompressed', async () => {
    const rows = history(1500);
    const s = await stack((url) => ({ ...page(rows, url), headers: { etag: '"part"', 'last-modified': 'Tue, 29 Dec 2026 00:00:00 GMT', 'x-kept': 'yes' } }));
    const res = await fetch(`${s.api}${SUMMARY}?limit=5000`, { headers: { 'if-none-match': '"part"', range: 'bytes=0-1' } });
    const body = await res.text();
    expect(['content-type', 'content-length', 'etag', 'last-modified', 'x-kept'].map((h) => res.headers.get(h))).toEqual(['application/json', String(body.length), null, null, 'yes']);
    expect(s.headers.map((h) => [h['if-none-match'], h.range, h['accept-encoding']])).toEqual([[undefined, undefined, 'identity'], [undefined, undefined, 'identity']]);
  });

  test('a visitor who leaves ends the read: no further part is asked for', async () => {
    const rows = history(5000);
    const leave = new AbortController();
    const s = await stack((url, nth) => {
      if (nth === 2) { leave.abort(); }
      return page(rows, url);
    });
    await expect(fetch(`${s.api}${SUMMARY}?limit=5000`, { signal: leave.signal })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 100));
    expect([s.asked.length, s.electrs]).toEqual([2, []]);
  });
});

test.each([
  [`${SUMMARY}?limit=5000`, { path: SUMMARY, cursor: null }],
  [`${SUMMARY}?limit=5000&after_txid=${'A'.repeat(64)}`, { path: SUMMARY, cursor: 'A'.repeat(64) }],
  [`/scripthash/${'b'.repeat(64)}/txs/summary?limit=5000`, { path: `/scripthash/${'b'.repeat(64)}/txs/summary`, cursor: null }],
  [SUMMARY, null],
  [`${SUMMARY}?limit=1000`, null],
  [`${SUMMARY}?limit=5000&order=desc`, null],
  [`${SUMMARY}?limit=5000&offset=0`, null],
  [`${SUMMARY}?limit=5000&after_txid=`, null],
  [`${SUMMARY}?limit=5000&after_txid=${'a'.repeat(64)}&after_txid=${'a'.repeat(64)}`, null],
  [`${SUMMARY}/${'a'.repeat(64)}?limit=5000`, null],
  ['/address/bc1qxyz/txs?limit=5000', null],
])('%s: read in parts, or passed on as it is', (url, request) => {
  expect(fullSummaryRequest(url)).toEqual(request);
});
