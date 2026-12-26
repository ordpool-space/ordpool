import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: { $getRawTransaction: jest.fn() } }));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: jest.fn(() => ({})) } }));

import { AtomicalParserService, InscriptionParserService, InscriptionPreviewService, StampParserService } from 'ordpool-parser';
import config from '../config';
import { contentReader, ContentReader, CONTENT_READING_LIMITS } from '../api/_ordpool/content-reading';
import { esploraClientContext, EsploraBusyError } from '../api/_ordpool/esplora-proxy-limits';
import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import memPool from '../api/mempool';
import ordpoolRoutes from '../api/explorer/_ordpool/ordpool.routes';

const T = 'ab'.repeat(32);
const TX = { txid: T, vin: [{ witness: [], scriptsig: '' }], vout: [{ scriptpubkey: '', value: 0 }], status: { confirmed: true } };

async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Run `fn` as the request of visitor `ip` (the content routes' context). */
function asVisitor<R>(ip: string, fn: () => Promise<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    esploraClientContext({ headers: { 'cf-connecting-ip': ip }, socket: {} } as any, {} as any, () => { fn().then(resolve, reject); });
  });
}

/** A fetch that stays open until told otherwise. */
function openFetch(): { fetch: () => Promise<object | undefined>, started: () => number, finish: (tx?: object) => void, fail: (e: Error) => void } {
  const open: Array<{ ok: (tx?: object) => void, no: (e: Error) => void }> = [];
  let started = 0;
  return {
    fetch: () => new Promise((ok, no) => { started++; open.push({ ok, no }); }),
    started: () => started,
    finish: (tx = {}) => open.splice(0).forEach((o) => o.ok(tx)),
    fail: (e) => open.splice(0).forEach((o) => o.no(e)),
  };
}

describe('ContentReader', () => {
  const limits = { concurrency: 3, perClient: 2, maxWaitMs: 100, maxQueue: 8, maxHoldMs: 5000 };

  test('the limits in use', () => {
    expect(CONTENT_READING_LIMITS).toEqual({ concurrency: 12, perClient: 3, maxWaitMs: 5000, maxQueue: 200, maxHoldMs: 30_000 });
  });

  test('a visitor over its share waits and is refused, another one gets the last place, a third waits for the class', async () => {
    const reader = new ContentReader(limits);
    const f = openFetch();
    const read = (ip: string): Promise<unknown> => asVisitor(ip, () => reader.read(f.fetch, () => ip));
    const a = [read('a'), read('a')];
    await expect(read('a')).rejects.toBeInstanceOf(EsploraBusyError);
    const b = read('b');
    await until(() => f.started() === 3, 'three fetches');
    await expect(read('c')).rejects.toBeInstanceOf(EsploraBusyError);
    expect(f.started()).toBe(3);
    f.finish();
    expect(await Promise.all([...a, b])).toEqual(['a', 'a', 'b']);
    expect([reader.limiter.active('content'), reader.limiter.waiting('content')]).toEqual([0, 0]);
  });

  test('the place is held while the transaction is read, not only while it is fetched', async () => {
    const reader = new ContentReader(limits);
    const during = await asVisitor('a', () => reader.read(async () => ({}), () => reader.limiter.active('content')));
    expect(during).toBe(1);
    const later = await asVisitor('a', () => reader.read(async () => ({}), async () => {
      await new Promise((r) => setTimeout(r, 20));
      return reader.limiter.active('content');
    }));
    expect(later).toBe(1);
    expect(reader.limiter.active('content')).toBe(0);
  });

  test('the place is free again after a failed fetch, a failed reading, and a missing transaction', async () => {
    const reader = new ContentReader({ ...limits, concurrency: 1, perClient: 1 });
    const boom = new Error('boom');
    await expect(asVisitor('a', () => reader.read(() => Promise.reject(boom), () => 1))).rejects.toBe(boom);
    await expect(asVisitor('a', () => reader.read(async () => ({}), () => { throw boom; }))).rejects.toBe(boom);
    const readTx = jest.fn();
    await expect(asVisitor('a', () => reader.read(async () => undefined, readTx))).resolves.toBeUndefined();
    expect(readTx).not.toHaveBeenCalled();
    await expect(asVisitor('a', () => reader.read(async () => ({}), async () => { throw boom; }))).rejects.toBe(boom);
    await expect(asVisitor('a', () => reader.read(async () => ({}), () => 'read'))).resolves.toBe('read');
    expect(reader.limiter.active('content')).toBe(0);
  });

  test('work that never ends holds up no other reading, and its place is free after the longest time', async () => {
    const reader = new ContentReader({ ...limits, maxHoldMs: 300 });
    const endless = asVisitor('a', () => reader.read(async () => ({}), () => new Promise<never>(() => undefined)));
    const failed = expect(endless).rejects.toThrow('reading a transaction took longer than 300 ms');
    await expect(asVisitor('b', () => reader.read(async () => ({}), () => reader.limiter.active('content')))).resolves.toBe(2);
    expect(reader.limiter.active('content')).toBe(1);
    await failed;
    expect(reader.limiter.active('content')).toBe(0);
    await expect(asVisitor('a', () => reader.read(async () => ({}), () => 'read'))).resolves.toBe('read');
  });

  test('a fetch that never ends gives its place back too, and a late transaction is not read', async () => {
    const reader = new ContentReader({ ...limits, maxHoldMs: 100 });
    const f = openFetch();
    const readTx = jest.fn();
    await expect(asVisitor('a', () => reader.read(f.fetch, readTx))).rejects.toThrow('longer than 100 ms');
    expect(reader.limiter.active('content')).toBe(0);
    f.finish();
    await asVisitor('a', () => reader.read(async () => ({}), () => 'next'));
    expect(readTx).not.toHaveBeenCalled();
  });

  test('outside a request no place is taken', async () => {
    const reader = new ContentReader(limits);
    const acquire = jest.spyOn(reader.limiter, 'acquire');
    await expect(reader.read(async () => ({}), () => 'read')).resolves.toBe('read');
    expect(acquire).not.toHaveBeenCalled();
  });

  test('the rest of the process gets its turn between two readings', async () => {
    const reader = new ContentReader({ ...limits, concurrency: 5, perClient: 5 });
    const seen: string[] = [];
    let turns = 0, stop = false;
    const other = (): void => { turns++; if (!stop) { setImmediate(other); } };
    setImmediate(other);
    const readAt: number[] = [];
    await Promise.all([1, 2, 3, 4, 5].map((n) => asVisitor('a', () => reader.read(async () => ({}), () => { seen.push(`${n}`); readAt.push(turns); }))));
    stop = true;
    expect(seen).toEqual(['1', '2', '3', '4', '5']);
    expect(new Set(readAt).size).toBe(5);
  });
});

describe('the content routes', () => {
  const fetchTx = bitcoinApi.$getRawTransaction as jest.Mock;
  const mempool = memPool.getMempool as jest.Mock;
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    const app = express();
    ordpoolRoutes.initRoutes(app);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  beforeEach(() => { fetchTx.mockReset().mockResolvedValue(TX); mempool.mockReset().mockReturnValue({}); });
  afterEach(() => jest.restoreAllMocks());

  function get(path: string, ip = '203.0.113.1'): Promise<{ status: number, body: string, cache?: string, retryAfter?: string }> {
    return new Promise((resolve, reject) => {
      http.get(url + path, { headers: { 'cf-connecting-ip': ip } }, (res) => {
        let body = '';
        res.on('data', (c) => body += c);
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, cache: res.headers['cache-control'], retryAfter: res.headers['retry-after'] as string | undefined }));
      }).on('error', reject);
    });
  }

  const inscription = (o: object = {}): any => ({
    contentType: 'text/plain', hasBody: true, contentSize: 2, inscriptionId: `${T}i0`,
    getContentEncoding: () => undefined, getDelegate: () => undefined, getDataRaw: () => new Uint8Array([104, 105]), getContent: async () => 'hi', ...o,
  });

  const active = (): number => contentReader.limiter.active('content');

  test.each([
    [`/content/${T}i0`, InscriptionParserService],
    [`/content/${T}`, InscriptionParserService],
    [`/preview/${T}i0`, InscriptionParserService],
    [`/stamp-content/${T}`, StampParserService],
    [`/atomical-content/${T}`, AtomicalParserService],
  ])('%s reads the transaction in its place, from a block and from the mempool', async (path, parser) => {
    const during: number[] = [];
    jest.spyOn(parser as typeof StampParserService, 'parse').mockImplementation((): any => { during.push(active()); return parser === InscriptionParserService as unknown ? [] : null; });
    expect((await get(path)).status).toBe(404);
    mempool.mockReturnValue({ [T]: TX });
    expect((await get(path)).status).toBe(404);
    expect(fetchTx).toHaveBeenCalledTimes(1);
    expect(during).toEqual([1, 1]);
    expect(active()).toBe(0);
  });

  test('an atomical lists its files in its place', async () => {
    const during: number[] = [];
    jest.spyOn(AtomicalParserService, 'parse').mockReturnValue({ getFiles: () => { during.push(active()); return []; } } as any);
    expect((await get(`/atomical-content/${T}`)).status).toBe(404);
    expect(during).toEqual([1]);
  });

  const D = 'cd'.repeat(32);

  /** T delegates to D, D has a body of its own. */
  function delegating(): void {
    fetchTx.mockImplementation(async (txid: string) => ({ ...TX, txid }));
    jest.spyOn(InscriptionParserService, 'parse').mockImplementation((tx: any) =>
      [tx.txid === T ? inscription({ contentType: 'image/png', hasBody: false, getDelegate: () => `${D}i0` }) : inscription()]);
  }

  test.each([
    ['without a delegate', false, 1],
    ['with a delegate', true, 2],
  ])('a preview %s is read and built in the same place', async (_name, delegate, places) => {
    if (delegate) { delegating(); } else { jest.spyOn(InscriptionParserService, 'parse').mockReturnValue([inscription()]); }
    const acquire = jest.spyOn(contentReader.limiter, 'acquire');
    const during: number[] = [];
    jest.spyOn(InscriptionPreviewService, 'getPreview').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 10));
      during.push(active());
      return { instructionsFor: '', previewContent: 'page', renderDirectly: false };
    });
    expect(await get(`/preview/${T}i0`)).toMatchObject({ status: 200, body: 'page' });
    expect(during).toEqual([1]);
    expect(acquire).toHaveBeenCalledTimes(places);
    expect(active()).toBe(0);
  });

  test.each([`/content/${T}i0`, `/content/${T}`, `/preview/${T}i0`])('%s with a delegate: the places follow one another, and only the id and whether it is settled are kept in between', async (path) => {
    delegating();
    jest.spyOn(InscriptionPreviewService, 'getPreview').mockResolvedValue({ instructionsFor: '', previewContent: 'page', renderDirectly: false });
    const read = jest.spyOn(contentReader, 'read');
    const before: number[] = [];
    const acquire = contentReader.limiter.acquire.bind(contentReader.limiter);
    jest.spyOn(contentReader.limiter, 'acquire').mockImplementation((cls, client) => { before.push(active()); return acquire(cls, client); });
    expect((await get(path)).status).toBe(200);
    expect(before).toEqual([0, 0]);
    expect(await read.mock.results[0].value).toEqual({ delegate: `${D}i0`, settled: false });
  });

  test.each([`/content/${T}i0`, `/content/${T}`, `/preview/${T}i0`])('%s with a hidden delegate: 404, and the delegate is not fetched', async (path) => {
    delegating();
    config.HIDDEN.INSCRIPTIONS.push(`${D}i0`);
    try {
      expect((await get(path)).status).toBe(404);
      expect(fetchTx.mock.calls.map((c) => c[0])).toEqual([T]);
    } finally { config.HIDDEN.INSCRIPTIONS.pop(); }
  });

  test('a visitor that left while waiting: nothing is fetched for it', async () => {
    const release = await Promise.all([1, 2, 3].map(() => contentReader.limiter.acquire('content', '203.0.113.1').granted));
    const read = jest.spyOn(contentReader, 'read');
    const req = http.get(`${url}/content/${T}i0`, { headers: { 'cf-connecting-ip': '203.0.113.1' } });
    req.on('error', () => undefined);
    await until(() => contentReader.limiter.waiting('content') === 1, 'the request waits');
    req.destroy();
    // By the time another visitor is answered, the server has seen the connection close.
    await get(`/content/${T}i0`, '198.51.100.9');
    fetchTx.mockClear();
    release.forEach((r) => r?.());
    await expect(read.mock.results[0].value).rejects.toBeInstanceOf(EsploraBusyError);
    expect(fetchTx).not.toHaveBeenCalled();
    expect(active()).toBe(0);
  });

  test.each([`/content/${T}i0`, `/preview/${T}i0`, `/stamp-content/${T}`, `/atomical-content/${T}`])('%s without a free place: 503 with Retry-After, never stored; another visitor is served', async (path) => {
    // The visitor holds its share, and the wait for a fourth place is over at once.
    const release = await Promise.all([1, 2, 3].map(() => contentReader.limiter.acquire('content', '203.0.113.1').granted));
    const acquire = contentReader.limiter.acquire.bind(contentReader.limiter);
    jest.spyOn(contentReader.limiter, 'acquire').mockImplementation((cls, client) => {
      const ticket = acquire(cls, client);
      setTimeout(() => { if (contentReader.limiter.waiting('content')) { ticket.cancel(); } }, 50);
      return ticket;
    });
    try {
      expect(await get(path)).toEqual({ status: 503, body: 'busy, retry shortly', cache: 'no-store', retryAfter: '5' });
      expect(fetchTx).not.toHaveBeenCalled();
      expect((await get(path, '198.51.100.9')).status).toBe(404);
    } finally { release.forEach((r) => r?.()); }
    expect(active()).toBe(0);
  });
});
