import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as path from 'path';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));
jest.mock('../api/explorer/_ordpool/ordpool-tx-fetch.helper', () => ({ __esModule: true, $fetchTxByTxid: jest.fn() }));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: () => ({}) } }));
jest.mock('../api/blocks', () => ({ __esModule: true, default: { getCurrentBlockHeight: () => 900_000, getBlocks: () => [] } }));

import { AtomicalParserService, InscriptionParserService, StampParserService } from 'ordpool-parser';
import config from '../config';
import { isOwnSpelling, readRecursionPath, RECURSION_ROUTES } from '../api/_ordpool/recursion-routes';
import { STREAMING_PROXY_LIMITS, StreamingProxy } from '../api/_ordpool/stream-from-upstream';
import { loadHiddenList } from '../api/explorer/_ordpool/hidden-content';
import { $fetchTxByTxid } from '../api/explorer/_ordpool/ordpool-tx-fetch.helper';
import ordpoolRoutes from '../api/explorer/_ordpool/ordpool.routes';
import { ordpoolCors } from '../ordpool-cors-middleware';
import { createRecursionProxyMiddleware } from '../recursion-proxy-middleware';

const ORD: { routes: string[] } = JSON.parse(fs.readFileSync(path.join(__dirname, '__fixtures__/ord-routes.json'), 'utf8'));
const SHOWN = 'aa'.repeat(32);
const HIDDEN = 'bb'.repeat(32);
const DELEGATES_TO_HIDDEN = 'cc'.repeat(32);

const listen = (handler: http.RequestListener): Promise<http.Server> =>
  new Promise((r) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => r(s)); });
const portOf = (s: http.Server): number => (s.address() as AddressInfo).port;

describe('the table of recursion endpoints', () => {
  test('has every recursion endpoint of ord and no other', () => {
    const recursion = ORD.routes.filter((r) => r.startsWith('/r/') || /^\/block(hash|height|time)(\/|$)/.test(r));
    expect(recursion.length).toBeGreaterThan(20);
    expect(Object.keys(RECURSION_ROUTES).sort()).toEqual(recursion.sort());
  });

  test('every endpoint of ord whose name says content is one', () => {
    for (const [route, answer] of Object.entries(RECURSION_ROUTES)) {
      expect([route, answer !== 'open']).toEqual([route, /content/.test(route)]);
    }
  });

  test('every content route of our own is known as an address of content', () => {
    const app = express();
    ordpoolRoutes.initRoutes(app);
    const own: string[] = (app as any)._router.stack.flatMap((l: any) => l.route && !l.route.path.startsWith('/api/') ? [l.route.path] : []);
    expect(own.sort()).toEqual(['/atomical-content/:txid', '/content/:inscriptionId', '/preview/:inscriptionId', '/stamp-content/:txid']);
    for (const route of own) { expect(isOwnSpelling(route.replace(/:\w+/, SHOWN))).toBe(true); }
  });

  test('a path is read as ord reads it: split, then decoded once', () => {
    const own = { answer: 'content', id: `${HIDDEN}i0`, path: `/r/undelegated-content/${HIDDEN}i0` };
    expect(readRecursionPath(`/r/undelegated-content/${HIDDEN}i0`)).toEqual(own);
    expect(readRecursionPath(`/r/undelegated-content/%62${HIDDEN.slice(1)}%690`)).toEqual(own);
    expect(readRecursionPath(`/%72/undelegated%2Dcontent/${HIDDEN.toUpperCase()}i0`)).toEqual(own);
    expect(readRecursionPath('/r/sat/1/at/-1/content')).toEqual({ answer: 'content of sat', path: '/r/sat/1/at/-1' });
    expect(readRecursionPath('/r/sat/7%C2%B0/at/%30/content')).toEqual({ answer: 'content of sat', path: '/r/sat/7%C2%B0/at/0' });
    expect(readRecursionPath(`/r/utxo/${SHOWN}:0`)).toEqual({ answer: 'open' });
    for (const bad of [`/r/undelegated-content/${HIDDEN}`, `/r/undelegated-content/%2562${HIDDEN.slice(1)}i0`, `/r/undelegated-content/%20${HIDDEN}i0`, `/r/undelegated-content/${HIDDEN}i+1`, '/r/tx/%zz', '/r/tx/%ff']) {
      expect([bad, readRecursionPath(bad)]).toEqual([bad, 'malformed']);
    }
    for (const unknown of ['/r/', '/r/new', `/r//undelegated-content/${HIDDEN}i0`, `/r/undelegated-content/${HIDDEN}i0/`, '/r/undelegated-content/', '/blockhash/1/2']) {
      expect([unknown, readRecursionPath(unknown)]).toEqual([unknown, undefined]);
    }
  });
});

describe('content by every path', () => {
  const YEAR = 'public, max-age=86400, s-maxage=31536000, no-transform';
  const DAY = 'public, max-age=86400, no-transform';
  let ord: http.Server;
  let app: http.Server;
  let asked: Array<{ url: string, visitor: unknown }>;
  let onSat: http.RequestListener;
  const streaming = new StreamingProxy({ ...STREAMING_PROXY_LIMITS, classes: { ...STREAMING_PROXY_LIMITS.classes, recursion: { concurrency: 4, perClient: 1, maxWaitMs: 50, maxQueue: 8 } } });
  const says = (id: unknown): http.RequestListener => (_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id })); };

  beforeAll(async () => {
    ord = await listen((req, res) => {
      asked.push({ url: req.url || '', visitor: req.headers['cf-connecting-ip'] });
      if (req.url?.startsWith('/r/sat/')) { onSat(req, res); return; }
      const missing = req.url?.endsWith('i404');
      res.writeHead(missing ? 404 : 200, { 'content-type': 'text/plain', 'cache-control': 'public, max-age=1209600, immutable' });
      res.end('from ord');
    });
    const e = express().use(ordpoolCors).use(createRecursionProxyMiddleware(`http://127.0.0.1:${portOf(ord)}`, streaming, 600));
    ordpoolRoutes.initRoutes(e);
    app = await listen(e);
  });
  afterAll(async () => { for (const s of [app, ord]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); } });
  beforeEach(() => {
    asked = [];
    onSat = says(`${SHOWN}i0`);
    config.HIDDEN.INSCRIPTIONS = [`${HIDDEN}i0`];
    ($fetchTxByTxid as jest.Mock).mockReset().mockImplementation(async (txid: string) => ({ txid, status: { confirmed: true, block_height: 1, block_hash: 'x' } }));
    const body = new Uint8Array(Buffer.from('ours'));
    jest.spyOn(InscriptionParserService, 'parse').mockImplementation((tx: any) => [{
      inscriptionId: 'x', contentType: 'image/png', hasBody: true, getContentEncoding: () => undefined, getDataRaw: () => body,
      getDelegate: () => tx.txid === DELEGATES_TO_HIDDEN ? `${HIDDEN}i0` : undefined,
    }] as any);
    jest.spyOn(StampParserService, 'parse').mockReturnValue({ type: 'Stamp', contentType: 'image/png', getDataRaw: () => body } as any);
    jest.spyOn(AtomicalParserService, 'parse').mockReturnValue({ getFiles: () => [{ contentType: 'image/png', data: body }] } as any);
  });
  afterEach(() => { config.HIDDEN.INSCRIPTIONS = []; jest.restoreAllMocks(); });

  function get(where: string, options: http.RequestOptions = {}): Promise<{ status: number, headers: http.IncomingHttpHeaders, body: string }> {
    return new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port: portOf(app), path: where, ...options }, (res) => {
        let body = '';
        res.on('data', (c) => body += c);
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
      }).on('error', reject).end();
    });
  }

  const BY_ID: Array<[string, (id: string) => string]> = [
    ['/content/<id>', (id) => `/content/${id}`],
    ['/preview/<id>', (id) => `/preview/${id}`],
    ['/r/undelegated-content/<id>', (id) => `/r/undelegated-content/${id}`],
  ];
  const BY_TXID: Array<[string, (txid: string) => string]> = [
    ['/content/<txid>', (t) => `/content/${t}`],
    ['/stamp-content/<txid>', (t) => `/stamp-content/${t}`],
    ['/atomical-content/<txid>', (t) => `/atomical-content/${t}`],
  ];
  const encoded = (id: string): string => `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;

  test.each([
    ...BY_ID.flatMap(([name, at]) => [
      [name, at(`${HIDDEN}i0`)], [`${name}, another index`, at(`${HIDDEN}i12`)], [`${name}, upper case`, at(`${HIDDEN.toUpperCase()}i0`)],
      [`${name}, percent signs`, at(encoded(`${HIDDEN}i0`))], [`${name}, a query`, `${at(`${HIDDEN}i0`)}?x=1`], [`${name}, a dot segment`, `/r/../${at(`${HIDDEN}i0`).slice(1)}`],
    ]),
    ...BY_TXID.flatMap(([name, at]) => [[name, at(HIDDEN)], [`${name}, upper case`, at(HIDDEN.toUpperCase())], [`${name}, percent signs`, at(encoded(HIDDEN))]]),
  ])('hidden, %s: refused, and nothing is asked for', async (name, where) => {
    for (const method of ['GET', 'HEAD']) {
      const r = await get(where, { method });
      // Express matches the path as written, so a dot segment leads to our own routes nowhere.
      const nowhere = name.includes('dot segment') && !where.includes('undelegated');
      expect([method, r.status]).toEqual([method, nowhere ? 404 : 451]);
      if (nowhere) { continue; }
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['access-control-allow-origin']).toBe('*');
      expect(r.body).toBe(method === 'HEAD' ? '' : 'This content is unavailable.');
    }
    expect(asked).toEqual([]);
    expect($fetchTxByTxid).not.toHaveBeenCalled();
  });

  test.each([...BY_ID.map(([n, at]) => [n, at(`${SHOWN}i0`)]), ...BY_TXID.map(([n, at]) => [n, at(SHOWN)])])('not hidden, %s: served, and kept long only under its own spelling', async (_name, where) => {
    const fromOrd = where.startsWith('/r/');
    const own = await get(where);
    expect([own.status, own.headers['cache-control']]).toEqual([200, fromOrd ? DAY : YEAR]);
    if (!where.startsWith('/preview')) { expect(own.body).toBe(fromOrd ? 'from ord' : 'ours'); }
    const id = where.split('/').pop() as string;
    const other = await get(where.replace(id, encoded(id)));
    expect([other.status, other.headers['cache-control'], other.body]).toEqual([200, 'no-store', own.body]);
  });

  test('content the ord instance does not have is not kept', async () => {
    const r = await get(`/r/undelegated-content/${SHOWN}i404`);
    expect([r.status, r.headers['cache-control']]).toEqual([404, 'no-store']);
  });

  test('the ord instance is asked under the one spelling', async () => {
    await get(`/r/undelegated-content/${encoded(`${SHOWN}i0`)}?x=1`);
    expect(asked.map((a) => a.url)).toEqual([`/r/undelegated-content/${SHOWN}i0`]);
  });

  describe('by its sat', () => {
    const WHERE = '/r/sat/7/at/-1/content';

    test('the ord instance says which inscription, the content is ours and not kept', async () => {
      const r = await get(WHERE, { headers: { 'cf-connecting-ip': '203.0.113.7' } });
      expect([r.status, r.body, r.headers['content-type'], r.headers['cache-control'], r.headers['access-control-allow-origin']]).toEqual([200, 'ours', 'image/png', 'no-store', '*']);
      expect(asked).toEqual([{ url: '/r/sat/7/at/-1', visitor: '203.0.113.7' }]);
      expect(streaming.limiter.active('recursion')).toBe(0);
    });

    test('a hidden inscription, and one whose delegate is hidden', async () => {
      onSat = says(`${HIDDEN}i3`);
      expect((await get(WHERE)).status).toBe(451);
      onSat = says(`${DELEGATES_TO_HIDDEN}i0`);
      expect((await get(WHERE)).status).toBe(404);
      expect(($fetchTxByTxid as jest.Mock).mock.calls.flat()).not.toContain(HIDDEN);
    });

    test.each([['no inscription there', says(null)], ['404', (_q, s) => { s.statusCode = 404; s.end('x'); }], ['400', (_q, s) => { s.statusCode = 400; s.end('x'); }]] as Array<[string, http.RequestListener]>)('%s: 404', async (_name, listener) => {
      onSat = listener;
      const r = await get(WHERE);
      expect([r.status, r.headers['cache-control'], r.headers['access-control-allow-origin']]).toEqual([404, 'no-store', '*']);
      expect($fetchTxByTxid).not.toHaveBeenCalled();
    });

    test.each([
      ['an error', (_q, s) => { s.statusCode = 503; s.end('x'); }], ['no JSON', (_q, s) => { s.end('x'); }], ['no id', says(undefined)], ['something else as id', says('../status')],
      ['a redirect', (q, s) => { if (q.url?.endsWith('/there')) { says(`${SHOWN}i0`)(q, s); return; } s.writeHead(302, { location: `http://127.0.0.1:${portOf(ord)}/r/sat/there` }); s.end(); }],
      ['silence', () => undefined], ['an answer that does not end', (_q, s) => { s.write('{'); }],
    ] as Array<[string, http.RequestListener]>)('%s: 502, and the place is free', async (_name, listener) => {
      onSat = listener;
      const r = await get(WHERE);
      expect([r.status, r.headers['cache-control'], r.headers['access-control-allow-origin']]).toEqual([502, 'no-store', '*']);
      expect($fetchTxByTxid).not.toHaveBeenCalled();
      expect(streaming.limiter.active('recursion')).toBe(0);
    });

    test('a visitor over its share gets 503; one that leaves gives its place back', async () => {
      onSat = () => undefined;
      const first = http.get({ host: '127.0.0.1', port: portOf(app), path: WHERE });
      first.on('error', () => undefined);
      while (asked.length === 0) { await new Promise((r) => setTimeout(r, 5)); }
      const second = await get(WHERE);
      expect([second.status, second.headers['retry-after'], second.headers['cache-control']]).toEqual([503, '2', 'no-store']);
      first.destroy();
      const end = Date.now() + 150;
      while (streaming.limiter.active('recursion') > 0 && Date.now() < end) { await new Promise((r) => setTimeout(r, 5)); }
      expect(streaming.limiter.active('recursion')).toBe(0);
    });
  });

  test('while the hidden list is not known: content 503, everything else as usual', async () => {
    process.env.HIDDEN_LIST_FILE = '/nowhere/list';
    loadHiddenList();
    try {
      for (const where of [...BY_ID.map(([, at]) => at(`${SHOWN}i0`)), ...BY_TXID.map(([, at]) => at(SHOWN)), '/r/sat/7/at/0/content']) {
        expect([where, (await get(where)).status]).toEqual([where, 503]);
      }
      expect((await get('/r/blockheight')).status).toBe(200);
    } finally {
      delete process.env.HIDDEN_LIST_FILE;
      loadHiddenList();
    }
  });

  test.each(['%2F', '%5C', '%00', '%0A', '%0d', '%1f', '%7F'])('a parameter with %s in it is not forwarded', async (character) => {
    for (const where of [`/r/tx/..${character}undelegated-content${character}${HIDDEN}i0`, `/r/sat/a${character}b/at/0/content`, `/r/utxo/${character}`, `/blockhash/1${character}`, `/r/undelegated-content/${SHOWN}i0${character}`]) {
      const r = await get(where);
      expect([where, r.status, r.headers['cache-control']]).toEqual([where, 400, 'no-store']);
    }
    expect(asked).toEqual([]);
  });

  test('an unknown path is not forwarded', async () => {
    for (const [where, status] of [['/r/new', 404], [`/r//undelegated-content/${SHOWN}i0`, 404], ['/r/tx/%zz', 400]] as const) {
      const r = await get(where);
      expect([where, r.status, r.headers['cache-control'], r.headers['access-control-allow-origin']]).toEqual([where, status, 'no-store', '*']);
    }
    expect(asked).toEqual([]);
  });
});
