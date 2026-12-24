import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as path from 'path';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: { $getRawTransaction: jest.fn() } }));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: jest.fn(() => ({})) } }));
jest.mock('../api/blocks', () => ({ __esModule: true, default: { getCurrentBlockHeight: jest.fn(), getBlocks: jest.fn() } }));

import { AtomicalParserService, InscriptionParserService, InscriptionPreviewService, StampParserService } from 'ordpool-parser';
import config from '../config';
import { ContentReader, contentReader } from '../api/_ordpool/content-reading';
import { esploraClientContext, EsploraBusyError } from '../api/_ordpool/esplora-proxy-limits';
import { ContentRequest, ParsedContent, parsedContent, PARSED_CONTENT_LIMITS, Part, Reading, SETTLED_DEPTH } from '../api/_ordpool/parsed-content';
import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import blocks from '../api/blocks';
import memPool from '../api/mempool';
import ordpoolRoutes from '../api/explorer/_ordpool/ordpool.routes';
import { keepInscription, serveInscription } from '../api/explorer/_ordpool/served-inscription';

const A = 'aa'.repeat(32);
const TIP = 900_000;
const mempool = memPool.getMempool as jest.Mock;
const tip = blocks.getCurrentBlockHeight as jest.Mock;
const newest = blocks.getBlocks as jest.Mock;

let clock = 0;
beforeEach(() => {
  clock = 1_000_000;
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  mempool.mockReset().mockReturnValue({});
  tip.mockReset().mockReturnValue(TIP);
  newest.mockReset().mockReturnValue([]);
});
afterEach(() => jest.restoreAllMocks());

const hashAt = (height: number): string => `hash${height}`;

/** A transaction with `list` in it, `depth` blocks deep; undefined: not in a block. */
function tx(txid: string, list: string[], depth?: number): any {
  const height = TIP - (depth ?? 0);
  return { txid, list, status: depth === undefined ? { confirmed: false } : { confirmed: true, block_height: height, block_hash: hashAt(height) } };
}

/** Runs `fn` as the request of a visitor. */
function asVisitor<R>(ip: string, fn: () => Promise<R>, res: object = {}): Promise<R> {
  return new Promise((resolve, reject) => {
    esploraClientContext({ headers: { 'cf-connecting-ip': ip }, socket: {} } as any, res as any, () => { fn().then(resolve, reject); });
  });
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('ParsedContent', () => {
  const parse = jest.fn();
  // A list of strings, each as many bytes as it is long.
  const reading = (kind = 'list'): Reading<string[]> => ({ kind, parse: (t: any) => { parse(t.txid); return [...t.list]; }, bytes: (l) => l.join('').length });
  const at = (n: number): Part<string[], string> => ({ name: `${n}`, of: (l) => l[n], bytes: (s) => s.length });
  const fetchTx = jest.fn();
  let store: ParsedContent;
  let reader: ContentReader;

  const limits = { ...PARSED_CONTENT_LIMITS, maxEntries: 3, maxBytes: 100, maxEntryBytes: 40, maxLargeKnown: 2 };
  beforeEach(() => {
    parse.mockReset();
    fetchTx.mockReset();
    reader = new ContentReader({ concurrency: 4, perClient: 2, maxWaitMs: 100, maxQueue: 8, maxHoldMs: 2000 });
    store = new ParsedContent(reader, limits);
  });

  function ask(txid = A, n = 0, more: Partial<ContentRequest<string[], string, unknown>> = {}): Promise<unknown> {
    return store.get({ reading: reading(), part: at(n), txid, fetchTx, use: (s) => s, usesPlace: false, ...more });
  }

  test('the limits in use', () => {
    expect(PARSED_CONTENT_LIMITS).toEqual({ maxEntries: 500, maxBytes: 64_000_000, maxEntryBytes: 8_000_000, unsettledMs: 10_000, largeGapMs: 5000, maxLargeKnown: 1000 });
    expect(SETTLED_DEPTH).toBe(6);
  });

  test('a settled transaction is read once, for every part of it, also for one that does not exist', async () => {
    fetchTx.mockResolvedValue(tx(A, ['one', 'two'], 6));
    expect([await ask(A, 0), await ask(A, 1), await ask(A, 7), await ask(A, 7)]).toEqual(['one', 'two', undefined, undefined]);
    clock += 1e9;
    expect(await ask(A, 1)).toBe('two');
    expect([fetchTx.mock.calls.length, parse.mock.calls.length]).toEqual([1, 1]);
  });

  test('two ways to read the same transaction do not mix', async () => {
    fetchTx.mockResolvedValue(tx(A, ['one'], 6));
    await ask();
    await ask(A, 0, { reading: reading('other') });
    expect(parse).toHaveBeenCalledTimes(2);
  });

  test.each([[0, 1], [5, 1], [6, 0]])('%i blocks deep: %i further reading after ten seconds', async (depth, further) => {
    fetchTx.mockResolvedValue(tx(A, ['one'], depth));
    await ask();
    clock += 9_999;
    await ask();
    expect(parse).toHaveBeenCalledTimes(1);
    clock += 1;
    await ask();
    expect(parse).toHaveBeenCalledTimes(1 + further);
  });

  test('a transaction that does not exist is asked for again', async () => {
    fetchTx.mockResolvedValueOnce(undefined).mockResolvedValue(tx(A, ['one'], 6));
    expect(await ask()).toBeUndefined();
    expect(await ask()).toBe('one');
  });

  test.each([
    ['outside the mempool and in no block', tx(A, ['one'])],
    ['in a block above the known tip', tx(A, ['one'], -1)],
    ['without a block hash', { ...tx(A, ['one'], 6), status: { confirmed: true, block_height: 5 } }],
    ['without a status', { txid: A, list: ['one'] }],
  ])('a transaction %s is not kept', async (_name, transaction) => {
    fetchTx.mockResolvedValue(transaction);
    expect([await ask(), await ask()]).toEqual(['one', 'one']);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(store.size).toEqual({ entries: 0, bytes: 0 });
  });

  test('mempool: the same txid with another witness is read anew, and one that left the mempool is not answered from memory', async () => {
    const first = tx(A, ['first']);
    const second = tx(A, ['second']);
    fetchTx.mockImplementation(async () => mempool()[A]);
    mempool.mockReturnValue({ [A]: first });
    clock += 1e9;
    expect([await ask(), await ask()]).toEqual(['first', 'first']);
    expect(parse).toHaveBeenCalledTimes(1);
    mempool.mockReturnValue({ [A]: second });
    expect(await ask()).toBe('second');
    mempool.mockReturnValue({});
    fetchTx.mockResolvedValue(tx(A, ['mined'], 0));
    expect(await ask()).toBe('mined');
  });

  test('a reading of one witness under way is not shared with a request for another', async () => {
    mempool.mockReturnValue({ [A]: tx(A, ['first']) });
    let open!: (t: unknown) => void;
    fetchTx.mockReturnValueOnce(new Promise((r) => { open = r; }));
    const one = ask();
    await until(() => fetchTx.mock.calls.length === 1, 'first fetch');
    const second = tx(A, ['second']);
    mempool.mockReturnValue({ [A]: second });
    fetchTx.mockResolvedValue(second);
    expect(await ask()).toBe('second');
    open(tx(A, ['first']));
    expect(await one).toBe('first');
    expect(await ask()).toBe('second');
  });

  test('the end of an older reading leaves the newer one to be joined', async () => {
    const open: Array<(t: unknown) => void> = [];
    fetchTx.mockImplementation(() => new Promise((r) => open.push(r)));
    mempool.mockReturnValue({ [A]: tx(A, ['first']) });
    const one = ask();
    await until(() => open.length === 1, 'the first fetch');
    mempool.mockReturnValue({ [A]: tx(A, ['second']) });
    const two = ask();
    await until(() => open.length === 2, 'the second fetch');
    open[0](tx(A, ['first']));
    await one;
    const three = ask();
    await new Promise((r) => setImmediate(r));
    expect(open.length).toBe(2);
    open[1](tx(A, ['second']));
    expect(await Promise.all([two, three])).toEqual(['second', 'second']);
  });

  test('a transaction that does not exist: those who joined hear it too', async () => {
    let open!: (t: unknown) => void;
    fetchTx.mockReturnValueOnce(new Promise((r) => { open = r; }));
    const first = ask();
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    const second = ask();
    open(undefined);
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    expect(fetchTx).toHaveBeenCalledTimes(1);
  });

  test('a block that left the main chain: what it held is not used any more', async () => {
    fetchTx.mockResolvedValue(tx(A, ['old'], 6));
    newest.mockReturnValue([{ height: TIP - 6, id: hashAt(TIP - 6) }]);
    expect([await ask(), await ask()]).toEqual(['old', 'old']);
    expect(parse).toHaveBeenCalledTimes(1);
    fetchTx.mockResolvedValue(tx(A, ['new'], 6));
    newest.mockReturnValue([{ height: TIP - 6, id: 'another block' }]);
    expect(await ask()).toBe('new');
    // The chain is shorter than the block's height for a moment.
    newest.mockReturnValue([]);
    tip.mockReturnValue(TIP - 7);
    fetchTx.mockResolvedValue(undefined);
    expect(await ask()).toBeUndefined();
  });

  test('requests at the same time share one reading and need no place of their own', async () => {
    let open!: (t: unknown) => void;
    fetchTx.mockReturnValue(new Promise((r) => { open = r; }));
    const first = asVisitor('a', () => ask(A, 0));
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    const others = Array.from({ length: 20 }, (_, i) => asVisitor('a', () => ask(A, i % 2)));
    await new Promise((r) => setImmediate(r));
    expect([reader.limiter.active('content'), reader.limiter.waiting('content')]).toEqual([1, 0]);
    open(tx(A, ['one', 'two']));
    expect(await first).toBe('one');
    expect(await Promise.all(others)).toEqual(Array.from({ length: 20 }, (_, i) => ['one', 'two'][i % 2]));
    expect(parse).toHaveBeenCalledTimes(1);
    expect(reader.limiter.active('content')).toBe(0);
  });

  test('a request that only waits for a place is not joined: another visitor reads for itself', async () => {
    const held = await Promise.all([1, 2].map(() => reader.limiter.acquire('content', 'a').granted));
    fetchTx.mockResolvedValue(tx(A, ['one'], 6));
    const waiting = asVisitor('a', () => ask());
    expect(await asVisitor('b', () => ask())).toBe('one');
    held.forEach((r) => r?.());
    // Its turn comes after the other one's reading, and it finds that.
    expect(await waiting).toBe('one');
    expect(parse).toHaveBeenCalledTimes(1);
  });

  test('a shared error is everybody\'s, nothing is kept, and the next request starts anew', async () => {
    let fail!: (e: Error) => void;
    fetchTx.mockReturnValueOnce(new Promise((_, r) => { fail = r; }));
    const all = [asVisitor('a', () => ask())];
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    all.push(asVisitor('b', () => ask()), asVisitor('c', () => ask(A, 1)));
    const settled = Promise.allSettled(all);
    fail(new Error('down'));
    expect((await settled).map((s) => (s as PromiseRejectedResult).reason?.message)).toEqual(['down', 'down', 'down']);
    expect([store.size.entries, reader.limiter.active('content')]).toEqual([0, 0]);
    fetchTx.mockResolvedValue(tx(A, ['one'], 6));
    expect(await ask()).toBe('one');
  });

  test('busy is the share of the visitor who started the reading: those who joined read for themselves, once', async () => {
    let fail!: (e: Error) => void;
    fetchTx.mockReturnValueOnce(new Promise((_, r) => { fail = r; }));
    const first = expect(asVisitor('a', () => ask())).rejects.toBeInstanceOf(EsploraBusyError);
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    const others = [asVisitor('b', () => ask()), asVisitor('c', () => ask(A, 1)), asVisitor('d', () => ask(A, 0, { usesPlace: true }))];
    await until(() => reader.limiter.active('content') === 2, 'd waits in its place');
    fetchTx.mockResolvedValue(tx(A, ['one', 'two'], 6));
    fail(new EsploraBusyError('tx'));
    await first;
    expect(await Promise.all(others)).toEqual(['one', 'two', 'one']);
    expect([fetchTx.mock.calls.length, parse.mock.calls.length, reader.limiter.active('content')]).toEqual([2, 1, 0]);
  });

  test.each([
    ['an ordinary transaction', ['n0', 'n1', 'n2', 'n3']],
    ['one with a result too large to keep', Array.from({ length: 50 }, (_, i) => `n${i}`)],
  ])('%s: a place that runs out while its request waits for another reading leaves nothing behind', async (_name, list) => {
    store = new ParsedContent(new ContentReader({ concurrency: 4, perClient: 2, maxWaitMs: 100, maxQueue: 8, maxHoldMs: 100 }), limits);
    // In no block: nothing of it is kept, so every request reads.
    fetchTx.mockResolvedValue(tx(A, list));
    await ask();
    clock += 5000;
    let fail!: (e: Error) => void;
    fetchTx.mockReturnValueOnce(new Promise((_, r) => { fail = r; }));
    // Read by the backend itself, without a place that could run out first.
    const first = expect(ask(A, 1)).rejects.toBeInstanceOf(EsploraBusyError);
    await until(() => fetchTx.mock.calls.length === 2, 'the second fetch');
    await expect(asVisitor('a', () => ask(A, 2, { usesPlace: true }))).rejects.toThrow('longer than 100 ms');
    fail(new EsploraBusyError('tx'));
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchTx).toHaveBeenCalledTimes(2);
    expect((store as any).running.size).toBe(0);
    clock += 5000;
    expect(await ask(A, 3)).toBe('n3');
  });

  test('the visitor who started the reading leaves: the others still get it', async () => {
    let open!: (t: unknown) => void;
    fetchTx.mockReturnValue(new Promise((r) => { open = r; }));
    const res = { destroyed: false };
    const first = asVisitor('a', () => ask(), res);
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    const second = asVisitor('b', () => ask());
    res.destroyed = true;
    open(tx(A, ['one'], 6));
    expect(await second).toBe('one');
    await first;
  });

  test('a reading that never ends ends for those who joined it too', async () => {
    store = new ParsedContent(new ContentReader({ concurrency: 4, perClient: 2, maxWaitMs: 100, maxQueue: 8, maxHoldMs: 100 }), limits);
    fetchTx.mockReturnValueOnce(new Promise(() => undefined));
    const first = expect(asVisitor('a', () => ask())).rejects.toThrow('longer than 100 ms');
    await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
    await expect(asVisitor('b', () => ask())).rejects.toThrow('longer than 100 ms');
    await first;
    fetchTx.mockResolvedValue(tx(A, ['one'], 6));
    expect(await asVisitor('b', () => ask())).toBe('one');
  });

  test('work of its own takes a place, also when nothing has to be read', async () => {
    fetchTx.mockResolvedValue(tx(A, ['one'], 6));
    const during = (): number => reader.limiter.active('content');
    expect(await asVisitor('a', () => ask(A, 0, { use: during, usesPlace: true }))).toBe(1);
    expect(await asVisitor('a', () => ask(A, 0, { use: during, usesPlace: true }))).toBe(1);
    expect(await asVisitor('a', () => ask(A, 0, { use: during }))).toBe(0);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  describe('what is kept is limited', () => {
    const id = (n: number): string => `${n}`.padStart(64, '0');
    beforeEach(() => fetchTx.mockImplementation(async (txid: string) => tx(txid, ['x'.repeat(10)], 6)));

    test('by number, the one unused for longest goes first', async () => {
      for (const n of [1, 2, 3, 1, 4]) { await ask(id(n)); }
      expect(store.size).toEqual({ entries: 3, bytes: 30 });
      parse.mockClear();
      await ask(id(1));
      expect(parse).not.toHaveBeenCalled();
      await ask(id(2));
      expect(parse).toHaveBeenCalledWith(id(2));
    });

    test('by bytes', async () => {
      fetchTx.mockImplementation(async (txid: string) => tx(txid, ['x'.repeat(40)], 6));
      for (const n of [1, 2, 3]) { await ask(id(n)); }
      expect(store.size).toEqual({ entries: 2, bytes: 80 });
    });
  });

  describe('a result too large to keep', () => {
    const B = 'bb'.repeat(32);
    const big = (): string[] => Array.from({ length: 50 }, (_, i) => `n${i}`);
    beforeEach(() => fetchTx.mockImplementation(async (txid: string) => tx(txid, big(), 6)));

    test('many requests for different parts: one reading per five seconds, the rest is told to come back', async () => {
      const outcomes: unknown[] = [];
      for (let i = 0; i < 20; i++) {
        outcomes.push(await ask(A, i).catch((e) => e instanceof EsploraBusyError ? 'busy' : e));
        clock += 1000;
      }
      expect(outcomes).toEqual(Array.from({ length: 20 }, (_, i) => i % 5 === 0 ? `n${i}` : 'busy'));
      expect(parse).toHaveBeenCalledTimes(4);
    });

    test('the part asked for is kept on its own', async () => {
      await ask(A, 3);
      expect(await ask(A, 3)).toBe('n3');
      expect(parse).toHaveBeenCalledTimes(1);
      expect(store.size).toEqual({ entries: 1, bytes: 2 });
    });

    test('a part that is too large itself is not kept', async () => {
      fetchTx.mockResolvedValue(tx(A, ['x'.repeat(41)], 6));
      await ask();
      expect(store.size.entries).toBe(0);
    });

    test('the limit is one for all ways to read and all transactions', async () => {
      await ask(A);
      clock += 5000;
      await ask(B, 0, { reading: reading('other') });
      clock += 4999;
      await expect(ask(A, 1)).rejects.toBeInstanceOf(EsploraBusyError);
      clock += 1;
      // Both known now, asked at once: one is read.
      const both = await Promise.allSettled([ask(A, 1), ask(B, 1, { reading: reading('other') })]);
      expect(both.map((s) => s.status)).toEqual(['fulfilled', 'rejected']);
    });

    test('only one at a time, however long it takes', async () => {
      await ask(A);
      clock += 5000;
      let open!: (t: unknown) => void;
      fetchTx.mockReturnValueOnce(new Promise((r) => { open = r; }));
      const slow = ask(A, 1);
      await until(() => fetchTx.mock.calls.length === 2, 'the second fetch');
      mempool.mockReturnValue({ [A]: {} });
      clock += 60_000;
      await expect(ask(A, 2)).rejects.toBeInstanceOf(EsploraBusyError);
      mempool.mockReturnValue({});
      open(tx(A, big(), 6));
      expect(await slow).toBe('n1');
      clock += 4999;
      await expect(ask(A, 2)).rejects.toBeInstanceOf(EsploraBusyError);
    });

    test('a refused request takes no place, and one that fails lets the next one in after the distance', async () => {
      await ask(A);
      const acquire = jest.spyOn(reader.limiter, 'acquire');
      await expect(asVisitor('a', () => ask(A, 1))).rejects.toBeInstanceOf(EsploraBusyError);
      expect(acquire).not.toHaveBeenCalled();
      clock += 5000;
      fetchTx.mockRejectedValueOnce(new Error('down'));
      await expect(asVisitor('a', () => ask(A, 1))).rejects.toThrow('down');
      clock += 4999;
      await expect(asVisitor('a', () => ask(A, 1))).rejects.toBeInstanceOf(EsploraBusyError);
      clock += 1;
      expect(await asVisitor('a', () => ask(A, 1))).toBe('n1');
    });

    test.each([[5, false], [6, true]])('%i blocks deep, a part kept on its own is settled: %s', async (depth, settled) => {
      fetchTx.mockResolvedValue(tx(A, big(), depth));
      const use = jest.fn((_value: string, isSettled: boolean) => isSettled);
      expect(await ask(A, 3, { use } as any)).toBe(settled);
      expect(await ask(A, 3, { use } as any)).toBe(settled);
      expect([use.mock.calls.length, parse.mock.calls.length]).toEqual([2, 1]);
    });

    test('a preview of a part that is kept on its own is served at once', async () => {
      await ask(A, 3);
      expect(await asVisitor('a', () => ask(A, 3, { usesPlace: true }))).toBe('n3');
      await expect(asVisitor('a', () => ask(A, 4, { usesPlace: true }))).rejects.toBeInstanceOf(EsploraBusyError);
      expect(parse).toHaveBeenCalledTimes(1);
    });

    test.each([false, true])('a reading under way is joined, work of its own: %s', async (usesPlace) => {
      await ask(A);
      clock += 5000;
      let open!: (t: unknown) => void;
      fetchTx.mockReturnValueOnce(new Promise((r) => { open = r; }));
      const first = asVisitor('a', () => ask(A, 1));
      await until(() => fetchTx.mock.calls.length === 2, 'the second fetch');
      const second = asVisitor('b', () => ask(A, 2, { usesPlace }));
      open(tx(A, big(), 6));
      expect(await Promise.all([first, second])).toEqual(['n1', 'n2']);
      expect(parse).toHaveBeenCalledTimes(2);
    });

    test('the transactions remembered as such are limited', async () => {
      for (const n of [1, 2, 3]) { await ask(`${n}`.repeat(64), 0); clock += 5000; }
      expect((store as any).large.size).toBe(2);
    });
  });
});

describe('the content routes', () => {
  const fetchTx = bitcoinApi.$getRawTransaction as jest.Mock;
  const FIXTURES = path.resolve(__dirname, '../api/explorer/_ordpool/__fixtures__');
  let server: http.Server;
  let url: string;
  let ids = 0;

  beforeAll(async () => {
    const app = express();
    ordpoolRoutes.initRoutes(app);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  beforeEach(() => fetchTx.mockReset().mockImplementation(async (txid: string) => tx(txid, [], 6)));
  afterEach(() => { config.HIDDEN.INSCRIPTIONS.length = 0; });

  function get(where: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((resolve, reject) => {
      http.get(url + where, { headers: { 'accept-encoding': 'br, gzip' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const { date, ...headers } = res.headers;
          resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
        });
      }).on('error', reject);
    });
  }

  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const inscription = (delegate?: string): any => ({
    contentType: 'image/png', hasBody: true, inscriptionId: 'x',
    getContentEncoding: () => undefined, getDelegate: () => delegate, getDataRaw: () => bytes,
  });
  const found = {
    inscriptions: (): any => [inscription()],
    stamp: (): any => ({ type: 'Stamp', contentType: 'image/png', getDataRaw: () => bytes }),
    atomical: (): any => ({ getFiles: () => [{ contentType: 'image/png', data: bytes }] }),
  };
  /** A txid nothing is kept for yet: the routes share one store. */
  const freshTxid = (): string => (++ids).toString(16).padStart(64, '0');

  const ROUTES: Array<[string, (txid: string) => string, any, () => any, any]> = [
    ['/content/<id>', (t) => `/content/${t}i0`, InscriptionParserService, found.inscriptions, []],
    ['/content/<txid>', (t) => `/content/${t}`, InscriptionParserService, found.inscriptions, []],
    ['/preview/<id>', (t) => `/preview/${t}i0`, InscriptionParserService, found.inscriptions, []],
    ['/stamp-content/<txid>', (t) => `/stamp-content/${t}`, StampParserService, found.stamp, null],
    ['/atomical-content/<txid>', (t) => `/atomical-content/${t}`, AtomicalParserService, found.atomical, null],
  ];

  describe.each(ROUTES)('%s', (_name, route, parser, result, nothing) => {
    test('the answer from memory is the same to the byte, from one reading', async () => {
      const parse = jest.spyOn(parser, 'parse').mockImplementation(result);
      const txid = freshTxid();
      const first = await get(route(txid));
      expect(first.status).toBe(200);
      expect(first.body.length).toBeGreaterThan(0);
      expect(await get(route(txid))).toEqual(first);
      expect([parse.mock.calls.length, fetchTx.mock.calls.length]).toEqual([1, 1]);
    });

    test('nothing found in an existing transaction is remembered, a missing transaction is not', async () => {
      const parse = jest.spyOn(parser, 'parse').mockReturnValue(nothing);
      const txid = freshTxid();
      expect([(await get(route(txid))).status, (await get(route(txid))).status]).toEqual([404, 404]);
      expect(parse).toHaveBeenCalledTimes(1);
      fetchTx.mockClear().mockRejectedValue({ response: { status: 404 } });
      const missing = freshTxid();
      expect([(await get(route(missing))).status, (await get(route(missing))).status]).toEqual([404, 404]);
      expect(fetchTx).toHaveBeenCalledTimes(2);
    });

    test('hidden after it was kept, and hidden while it is read: 451 without the content', async () => {
      jest.spyOn(parser, 'parse').mockImplementation(result);
      const kept = freshTxid();
      expect((await get(route(kept))).status).toBe(200);
      config.HIDDEN.INSCRIPTIONS.push(kept);
      const refused = { status: 451, body: Buffer.from('This content is unavailable.') };
      expect(await get(route(kept))).toMatchObject({ ...refused, headers: { 'cache-control': 'no-store' } });

      const txid = freshTxid();
      let open!: (t: unknown) => void;
      fetchTx.mockClear().mockReturnValueOnce(new Promise((r) => { open = r; }));
      const joined = jest.spyOn(parsedContent, 'get');
      const waiting = [get(route(txid)), get(route(txid))];
      await until(() => joined.mock.calls.length === 2, 'both requests');
      config.HIDDEN.INSCRIPTIONS.push(txid);
      open(tx(txid, [], 6));
      for (const answer of await Promise.all(waiting)) { expect(answer).toMatchObject(refused); }
      expect(fetchTx).toHaveBeenCalledTimes(1);
    });
  });

  test.each([
    ['/content/<id>', (t: string) => `/content/${t}i0`, InscriptionParserService, found.inscriptions],
    ['/stamp-content/<txid>', (t: string) => `/stamp-content/${t}`, StampParserService, found.stamp],
    ['/atomical-content/<txid>', (t: string) => `/atomical-content/${t}`, AtomicalParserService, found.atomical],
  ] as Array<[string, (t: string) => string, any, () => any]>)('%s sends the kept bytes themselves, and leaves them as they are', async (_name, route, parser, result) => {
    jest.spyOn(parser, 'parse').mockImplementation(result);
    const sent: Buffer[] = [];
    const send = express.response.send;
    jest.spyOn(express.response, 'send').mockImplementation(function (this: any, body: any) { sent.push(body); return send.call(this, body); });
    const txid = freshTxid();
    await get(route(txid));
    await get(route(txid));
    expect(sent.map((b) => [...b])).toEqual([[...bytes], [...bytes]]);
    // Memory of exactly these bytes: a small copy would sit in Node's shared pool.
    expect(sent[0].buffer.byteLength).toBe(bytes.length);
    expect(sent[0].buffer).toBe(sent[1].buffer);
  });

  const YEAR = 'public, max-age=86400, s-maxage=31536000, no-transform';
  const SHORT = 'public, max-age=10, s-maxage=10, no-transform';
  test.each(ROUTES)('%s: a year from the edge only once its transaction is settled, read or kept', async (_name, route, parser, result) => {
    jest.spyOn(parser, 'parse').mockImplementation(result);
    for (const [depth, expected] of [[undefined, SHORT], [0, SHORT], [5, SHORT], [6, YEAR], [1000, YEAR]] as const) {
      const txid = freshTxid();
      const transaction = tx(txid, [], depth);
      fetchTx.mockResolvedValue(transaction);
      // Not in a block: the mempool has it, and its result is kept as well.
      mempool.mockReturnValue(depth === undefined ? { [txid]: transaction } : {});
      expect([depth, (await get(route(txid))).headers['cache-control']]).toEqual([depth, expected]);
      expect([depth, (await get(route(txid))).headers['cache-control']]).toEqual([depth, expected]);
      expect(parser.parse).toHaveBeenCalledTimes(1);
      parser.parse.mockClear();
    }
  });

  test('requests that share one reading get the same cache time', async () => {
    jest.spyOn(StampParserService, 'parse').mockImplementation(found.stamp);
    for (const [depth, expected] of [[5, SHORT], [6, YEAR]] as const) {
      const txid = freshTxid();
      let open!: (t: unknown) => void;
      fetchTx.mockReset().mockReturnValueOnce(new Promise((r) => { open = r; }));
      const answers = [get(`/stamp-content/${txid}`), get(`/stamp-content/${txid}`)];
      await until(() => fetchTx.mock.calls.length === 1, 'the fetch');
      await new Promise((r) => setTimeout(r, 20));
      open(tx(txid, [], depth));
      expect((await Promise.all(answers)).map((r) => r.headers['cache-control'])).toEqual([expected, expected]);
      expect(fetchTx).toHaveBeenCalledTimes(1);
    }
  });

  test.each([
    ['/content/<id>', (t: string) => `/content/${t}i0`, 'image/png'],
    ['/content/<txid>', (t: string) => `/content/${t}`, 'image/png'],
    ['/preview/<id>, an image', (t: string) => `/preview/${t}i0`, 'image/png'],
    ['/preview/<id>, a page', (t: string) => `/preview/${t}i0`, 'text/html'],
  ])('%s with a delegate: both transactions have to be settled', async (_name, route, contentType) => {
    for (const [own, other, expected] of [[6, 6, YEAR], [5, 6, SHORT], [6, 5, SHORT], [5, 5, SHORT]] as const) {
      const [txid, delegate] = [freshTxid(), freshTxid()];
      jest.spyOn(InscriptionParserService, 'parse').mockImplementation((t: any) => [{ ...inscription(t.txid === txid ? `${delegate}i0` : undefined), contentType: t.txid === txid ? 'image/png' : contentType }]);
      fetchTx.mockImplementation(async (id: string) => tx(id, [], id === txid ? own : other));
      const r = await get(route(txid));
      expect([own, other, r.status, r.headers['cache-control']]).toEqual([own, other, 200, expected]);
    }
  });

  test.each([
    ['/content/<id>', (t: string) => `/content/${t}i0`],
    ['/content/<txid>', (t: string) => `/content/${t}`],
    ['/preview/<id>', (t: string) => `/preview/${t}i0`],
  ])('%s: a delegate hidden while it is read is not served', async (_name, route) => {
    const [txid, delegate] = [freshTxid(), freshTxid()];
    jest.spyOn(InscriptionParserService, 'parse').mockImplementation((t: any) => [inscription(t.txid === txid ? `${delegate}i0` : undefined)]);
    let open!: (t: unknown) => void;
    fetchTx.mockImplementation((id: string) => id === txid ? Promise.resolve(tx(id, [], 6)) : new Promise((r) => { open = r; }));
    const answer = get(route(txid));
    await until(() => open !== undefined, 'the fetch of the delegate');
    config.HIDDEN.INSCRIPTIONS.push(delegate);
    open(tx(delegate, [], 6));
    expect((await answer).status).toBe(404);
  });

  test.each([['without a delegate', false], ['with a delegate', true]])('a preview %s is built in a place, also from what is kept', async (_name, delegates) => {
    const [txid, delegate] = [freshTxid(), freshTxid()];
    jest.spyOn(InscriptionParserService, 'parse').mockImplementation((t: any) => [inscription(delegates && t.txid === txid ? `${delegate}i0` : undefined)]);
    const during: number[] = [];
    jest.spyOn(InscriptionPreviewService, 'getPreview').mockImplementation(async () => {
      during.push(contentReader.limiter.active('content'));
      return { instructionsFor: '', previewContent: 'page', renderDirectly: false };
    });
    await get(`/preview/${txid}i0`);
    await get(`/preview/${txid}i0`);
    expect(during).toEqual([1, 1]);
    expect(fetchTx).toHaveBeenCalledTimes(delegates ? 2 : 1);
  });

  // The preview gets a kept copy instead of the parser's own artifact.
  const push = (b: Buffer): string => b.length < 0x4c ? b.length.toString(16).padStart(2, '0') + b.toString('hex') : '4c' + b.length.toString(16).padStart(2, '0') + b.toString('hex');
  const GZIP_HI = Buffer.from('1f8b08000000000000 03cbc804 00ac2a93d802000000'.replace(/ /g, ''), 'hex');
  test.each([
    ['text/plain;charset=utf-8', 'hello', undefined], ['application/json', '{"p":"brc-20"}', undefined], ['text/javascript', 'let a = 1;', undefined],
    ['image/png', 'x', undefined], ['audio/mpeg', 'x', undefined], ['video/mp4', 'x', undefined], ['font/woff2', 'x', undefined], ['text/markdown', '# x', undefined],
    ['model/gltf-binary', 'x', undefined], ['application/pdf', 'x', undefined], ['text/html', '<p>', undefined], ['foo/bar', 'x', undefined], [undefined, 'x', undefined],
    ['text/plain', GZIP_HI, 'gzip'], ['image/png', GZIP_HI, 'gzip'], ['text/plain', 'broken', 'br'],
  ])('the preview of %s from a kept copy equals the one from the parser', async (type, body, encoding) => {
    const field = (tag: string, value?: string): string => value === undefined ? '' : tag + push(Buffer.from(value));
    const script = '0063' + push(Buffer.from('ord')) + field('0101', type) + field('0109', encoding) + '00' + push(Buffer.from(body as string)) + '68';
    const parsed = InscriptionParserService.parse({ txid: A, vin: [{ witness: [script, 'c0' + '11'.repeat(32)] }] } as any)[0];
    const served = serveInscription(keepInscription(parsed), true);
    expect(await InscriptionPreviewService.getPreview(served as any)).toEqual(await InscriptionPreviewService.getPreview(parsed));
    expect([served.contentType, served.hasBody, served.contentSize, served.getContentEncoding(), served.getDelegate(), await served.getDataUri()])
      .toEqual([parsed.contentType, parsed.hasBody, parsed.contentSize, parsed.getContentEncoding(), parsed.getDelegate(), await parsed.getDataUri()]);
    expect(Buffer.from(served.getDataRaw())).toEqual(Buffer.from(parsed.getDataRaw()));
  });

  test('a kept inscription shares no memory with the parser\'s', () => {
    const TXID = '430901147831e41111aced3895ee4b9742cf72ac3cffa132624bd38c551ef379';
    const parsed = InscriptionParserService.parse(JSON.parse(fs.readFileSync(path.join(FIXTURES, `tx_${TXID}.json`), 'utf8')))[0];
    const whole = new Uint8Array(1000);
    whole.set(parsed.getDataRaw(), 100);
    const kept = keepInscription({ ...parsed, getDataRaw: () => whole.subarray(100, 100 + parsed.contentSize) });
    expect(kept.body.buffer.byteLength).toBe(parsed.contentSize);
    expect(Buffer.from(kept.body)).toEqual(Buffer.from(parsed.getDataRaw()));
  });
});
