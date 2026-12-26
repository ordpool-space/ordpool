import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';

jest.mock('../api/explorer/_ordpool/ordpool-inscriptions.api', () => ({ __esModule: true, default: { $getInscriptionOrDelegeate: jest.fn(), $getFirstImageInscription: jest.fn() } }));
jest.mock('../api/explorer/_ordpool/ordpool-stamps.api', () => ({ __esModule: true, default: { $getStamp: jest.fn() } }));
jest.mock('../api/explorer/_ordpool/ordpool-atomicals.api', () => ({ __esModule: true, default: { $getFirstAtomicalImage: jest.fn() } }));

import inscriptionsApi from '../api/explorer/_ordpool/ordpool-inscriptions.api';
import stampsApi from '../api/explorer/_ordpool/ordpool-stamps.api';
import atomicalsApi from '../api/explorer/_ordpool/ordpool-atomicals.api';
import ordpoolRoutes from '../api/explorer/_ordpool/ordpool.routes';
import { loadHiddenList } from '../api/explorer/_ordpool/hidden-content';
import { ordpoolCors } from '../ordpool-cors-middleware';
import { createRecursionProxyMiddleware } from '../recursion-proxy-middleware';

const POLICY = "default-src 'self' https://ord.ordpool.space https://ordinals.com 'unsafe-eval' 'unsafe-inline' data: blob:; sandbox allow-scripts";
const TXID = 'ab'.repeat(32);
const find = {
  inscription: inscriptionsApi.$getInscriptionOrDelegeate as unknown as jest.Mock,
  stamp: stampsApi.$getStamp as unknown as jest.Mock,
  atomical: atomicalsApi.$getFirstAtomicalImage as unknown as jest.Mock,
};
const CONTENT_PATHS = [`/content/${TXID}i0`, `/preview/${TXID}i0`, `/stamp-content/${TXID}`, `/atomical-content/${TXID}`];
const RECURSION_PATHS = [`/r/undelegated-content/${TXID}i0`, '/r/sat/1/at/0/content', '/r/blockheight', '/blockheight'];

const listen = (handler: http.RequestListener): Promise<http.Server> =>
  new Promise((r) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => r(s)); });
const portOf = (s: http.Server): number => (s.address() as AddressInfo).port;

describe('the policy of answers that can carry inscribed bytes', () => {
  let ord: http.Server;
  let app: http.Server;
  let ordRequests: number;

  beforeAll(async () => {
    ord = await listen((req, res) => {
      ordRequests++;
      if (req.url === '/r/sat/1/at/0') {
        res.end(JSON.stringify({ id: `${TXID}i0` }));
        return;
      }
      res.writeHead(req.url?.includes('missing') ? 404 : 200, { 'content-type': 'text/html;charset=utf-8', 'content-security-policy': "default-src 'none'" });
      res.end('<p>x</p>');
    });
    const e = express();
    // As in index.ts: the recursion endpoints first, then the routes.
    e.use(ordpoolCors).use(createRecursionProxyMiddleware(`http://127.0.0.1:${portOf(ord)}`));
    ordpoolRoutes.initRoutes(e);
    app = await listen(e);
  });
  afterAll(async () => { for (const s of [app, ord]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); } });
  beforeEach(() => {
    ordRequests = 0;
    find.inscription.mockReset().mockResolvedValue(undefined);
    find.stamp.mockReset().mockResolvedValue(undefined);
    find.atomical.mockReset().mockResolvedValue(undefined);
  });

  function get(path: string, headers: http.OutgoingHttpHeaders = {}): Promise<{ status: number, headers: http.IncomingHttpHeaders, body: string }> {
    return new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: portOf(app), path, headers }, (res) => {
        let body = '';
        res.on('data', (c) => body += c);
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
      }).on('error', reject);
    });
  }

  const png = new Uint8Array([1, 2]);
  function everythingExists(contentEncoding?: string): void {
    const inscription = { contentType: 'text/html', hasBody: true, contentSize: 2, getContentEncoding: () => contentEncoding, getDataRaw: () => png };
    find.inscription.mockImplementation(async (_id, use) => use ? { inscription } : inscription);
    find.stamp.mockResolvedValue({ contentType: 'text/html', getDataRaw: () => png });
    find.atomical.mockResolvedValue({ contentType: 'image/png', data: png });
  }

  test.each(CONTENT_PATHS)('%s: served, missing and failed', async (path) => {
    everythingExists();
    const served = await get(path);
    expect([served.status, served.headers['content-security-policy']]).toEqual([200, POLICY]);
    expect(served.headers['content-type']).not.toContain('text/plain');

    Object.values(find).forEach((f) => f.mockReset().mockResolvedValue(undefined));
    const missing = await get(path);
    expect([missing.status, missing.headers['content-security-policy']]).toEqual([404, POLICY]);
    expect(missing.headers['content-type']).toMatch(/^text\/plain; ?charset=utf-8$/);

    Object.values(find).forEach((f) => f.mockRejectedValue(new Error('x')));
    const failed = await get(path);
    expect([failed.status, failed.headers['content-security-policy']]).toEqual([500, POLICY]);
    expect(failed.headers['content-type']).toMatch(/^text\/plain; ?charset=utf-8$/);
  });

  test.each(CONTENT_PATHS.slice(0, 2))('%s: 406 names the accepted encodings as plain text', async (path) => {
    everythingExists('br');
    const r = await get(path, { 'accept-encoding': '<b>x</b>' });
    expect([r.status, r.headers['content-security-policy'], r.headers['x-content-type-options'], r.headers['cache-control']]).toEqual([406, POLICY, 'nosniff', 'no-store']);
    expect(r.headers['content-type']).toMatch(/^text\/plain; ?charset=utf-8$/);
    expect(r.body).toContain('<b>x</b>');
  });

  test.each([...RECURSION_PATHS, '/r/tx/missing'])('%s carries it, not the one of the ord instance', async (path) => {
    everythingExists();
    const r = await get(path);
    expect([r.status, r.headers['content-security-policy']]).toEqual([path === '/r/tx/missing' ? 404 : 200, POLICY]);
  });

  test('a recursion endpoint whose ord instance is away carries it', async () => {
    const e = await listen(express().use(createRecursionProxyMiddleware('http://127.0.0.1:1')));
    try {
      const r = await new Promise<http.IncomingMessage>((resolve) => http.get({ host: '127.0.0.1', port: portOf(e), path: '/r/blockheight' }, (res) => { res.resume(); resolve(res); }));
      expect([r.statusCode, r.headers['content-security-policy']]).toEqual([502, POLICY]);
    } finally { e.closeAllConnections(); e.close(); }
  });

  test.each(CONTENT_PATHS)('%s: 503 while the hidden list is not known, and nothing is read', async (path) => {
    everythingExists();
    process.env.HIDDEN_LIST_FILE = '/nowhere/list';
    loadHiddenList();
    try {
      const r = await get(path);
      expect([r.status, r.headers['cache-control'], r.body]).toEqual([503, 'no-store', 'Content is not available right now.']);
      Object.values(find).forEach((f) => expect(f).not.toHaveBeenCalled());
    } finally {
      delete process.env.HIDDEN_LIST_FILE;
      loadHiddenList();
    }
    expect((await get(path)).status).toBe(200);
  });

  test.each([...CONTENT_PATHS, ...RECURSION_PATHS])('%s is not served as a service worker', async (path) => {
    everythingExists();
    const r = await get(path, { 'service-worker': 'script' });
    expect([r.status, r.headers['cache-control'], r.headers['content-security-policy']]).toEqual([403, 'no-store', POLICY]);
    expect(r.headers['content-type']).toContain('text/plain');
    expect(ordRequests).toBe(0);
    Object.values(find).forEach((f) => expect(f).not.toHaveBeenCalled());
  });
});
