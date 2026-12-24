import express, { Request, RequestHandler, Response } from 'express';
import * as http from 'http';
import * as net from 'net';
import { AddressInfo, Socket } from 'net';
import { Writable } from 'stream';
import { StreamingProxy, StreamingProxyLimits } from '../api/_ordpool/stream-from-upstream';
import { createInscriptionAssetsProxyMiddleware } from '../inscription-assets-proxy-middleware';
import { createRecursionProxyMiddleware } from '../recursion-proxy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));

const servers: http.Server[] = [];
let upstreamSockets: Set<Socket>;

async function listen(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

const limits = (over: { idleTimeoutMs?: number; perClient?: number; maxWaitMs?: number } = {}): StreamingProxyLimits => {
  const cls = { concurrency: 100, perClient: over.perClient ?? 100, maxWaitMs: over.maxWaitMs ?? 5000, maxQueue: 100 };
  return { classes: { recursion: cls, assets: cls }, idleTimeoutMs: over.idleTimeoutMs ?? 5000, retryAfterS: 2 };
};

/** Each proxy in front of `upstreamPort`, and a path it serves. */
const PROXIES: Array<[string, string, (upstreamPort: number, streaming: StreamingProxy) => RequestHandler]> = [
  ['recursion', '/r/undelegated-content/x', (port, streaming) => createRecursionProxyMiddleware(`http://127.0.0.1:${port}`, streaming)],
  ['assets', '/resources/inscription-assets/x.js', (port, streaming) =>
    createInscriptionAssetsProxyMiddleware('spa.example', streaming, (o) => http.request({ ...o, host: '127.0.0.1', port } as http.RequestOptions))],
];

async function until(what: () => boolean, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (what()) { return true; }
    await new Promise((r) => setTimeout(r, 5));
  }
  return what();
}

/** Sends until the other side stops reading, more than all buffers on the way hold. */
function endless(res: http.ServerResponse): void {
  const chunk = Buffer.alloc(64 * 1024, 'x');
  const more = (): void => { while (!res.destroyed && res.write(chunk)) { /* until the buffers are full */ } };
  res.on('drain', more);
  more();
}

interface Answer { status: number; headers: http.IncomingHttpHeaders; body: string; whole: boolean }

function get(port: number, path: string, headers: http.OutgoingHttpHeaders = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      const done = (): void => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString(), whole: res.complete });
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('error', () => undefined);
      res.on('close', done);
    }).on('error', reject);
  });
}

beforeEach(() => { upstreamSockets = new Set(); });
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
});

describe.each(PROXIES)('the %s proxy', (_name, path, create) => {
  async function start(upstream: http.RequestListener, over: Parameters<typeof limits>[0] = {}): Promise<number> {
    const { server, port } = await listen(upstream);
    server.on('connection', (socket) => {
      upstreamSockets.add(socket);
      socket.on('close', () => upstreamSockets.delete(socket));
    });
    const app = express();
    const mount = path.startsWith('/resources') ? '/resources/inscription-assets' : '/';
    app.use(mount, create(port, new StreamingProxy(limits(over))));
    return (await listen(app)).port;
  }

  test('a client that leaves in the middle of a large answer: the upstream connection is closed', async () => {
    const port = await start((_req, res) => endless(res));
    await new Promise<void>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        res.once('data', () => { req.destroy(); resolve(); });
        res.on('error', () => undefined);
      });
      req.on('error', () => undefined);
    });
    expect(await until(() => upstreamSockets.size === 0)).toBe(true);
  });

  test('a client that leaves before the answer starts: the upstream connection is closed', async () => {
    let asked = 0;
    const port = await start(() => { asked++; });
    const req = http.get({ host: '127.0.0.1', port, path, agent: false });
    req.on('error', () => undefined);
    expect(await until(() => asked === 1)).toBe(true);
    expect(upstreamSockets.size).toBe(1);
    req.destroy();
    expect(await until(() => upstreamSockets.size === 0)).toBe(true);
  });

  test('an upstream that never answers: 503 with Retry-After, and its connection is closed', async () => {
    const port = await start(() => undefined, { idleTimeoutMs: 60 });
    const r = await get(port, path);
    expect([r.status, r.body, r.headers['retry-after'], r.headers['cache-control']]).toEqual([503, 'upstream timeout', '2', 'no-store']);
    expect(await until(() => upstreamSockets.size === 0)).toBe(true);
  });

  test('an upstream that falls silent in the middle: the client connection ends, and so does the upstream one', async () => {
    const port = await start((_req, res) => { res.writeHead(200, { 'content-length': '100' }); res.write('half'); }, { idleTimeoutMs: 60 });
    const r = await get(port, path);
    expect([r.status, r.body, r.whole]).toEqual([200, 'half', false]);
    expect(await until(() => upstreamSockets.size === 0)).toBe(true);
  });

  test('an upstream that breaks off in the middle: the client connection ends', async () => {
    const port = await start((_req, res) => { res.writeHead(200, { 'content-length': '100' }); res.write('half', () => res.destroy()); });
    const r = await get(port, path);
    expect([r.status, r.whole]).toEqual([200, false]);
  });

  test('a client that stops reading a large answer: both connections end, its place is free again', async () => {
    let large: Socket | null = null;
    const port = await start((req, res) => { if (req.url?.endsWith('?small')) { res.end('next'); } else { large = req.socket; endless(res); } }, { idleTimeoutMs: 100, perClient: 1 });
    const client = net.connect(port, '127.0.0.1', () => client.write(`GET ${path} HTTP/1.1\r\nHost: a\r\n\r\n`));
    client.on('error', () => undefined);
    await new Promise<void>((resolve) => client.once('data', () => { client.pause(); resolve(); }));
    // The same client's next request waits for the only place it has.
    expect((await get(port, path + '?small')).body).toBe('next');
    expect(await until(() => large?.destroyed === true)).toBe(true);
    client.resume();
    expect(await until(() => client.destroyed)).toBe(true);
  });

  test('a slow answer that keeps coming is not cut', async () => {
    const port = await start((_req, res) => {
      let n = 0;
      const t = setInterval(() => { res.write(String(n++)); if (n === 8) { clearInterval(t); res.end(); } }, 50);
    }, { idleTimeoutMs: 200 });
    const r = await get(port, path);
    expect([r.status, r.body, r.whole]).toEqual([200, '01234567', true]);
  });

  test('one client holds its share, its next request waits, another client is served', async () => {
    const open: http.ServerResponse[] = [];
    const port = await start((_req, res) => { open.push(res); }, { perClient: 2 });
    const a = { 'cf-connecting-ip': '203.0.113.7' };
    const waiting = [get(port, path, a), get(port, path, a), get(port, path, a)];
    expect(await until(() => open.length === 2)).toBe(true);
    const other = get(port, path, { 'cf-connecting-ip': '203.0.113.8' });
    expect(await until(() => open.length === 3)).toBe(true);
    open[2].end('b');
    expect((await other).body).toBe('b');
    expect(open).toHaveLength(3);
    open[0].end('a');
    expect(await until(() => open.length === 4)).toBe(true);
    open[1].end('a');
    open[3].end('a');
    expect((await Promise.all(waiting)).map((r) => [r.status, r.body])).toEqual([[200, 'a'], [200, 'a'], [200, 'a']]);
  });

  test('a request that waited too long for its turn: 503 with Retry-After, the upstream is not asked', async () => {
    const open: http.ServerResponse[] = [];
    const port = await start((_req, res) => { open.push(res); }, { perClient: 1, maxWaitMs: 60 });
    const first = get(port, path);
    expect(await until(() => open.length === 1)).toBe(true);
    const r = await get(port, path);
    expect([r.status, r.body, r.headers['retry-after'], r.headers['cache-control']]).toEqual([503, 'busy, retry shortly', '2', 'no-store']);
    expect(open).toHaveLength(1);
    open[0].end('a');
    expect((await first).status).toBe(200);
  });

  test('a client that leaves while it waits gives its place up', async () => {
    const open: http.ServerResponse[] = [];
    const port = await start((_req, res) => { open.push(res); }, { perClient: 1 });
    const first = get(port, path);
    expect(await until(() => open.length === 1)).toBe(true);
    const gone = http.get({ host: '127.0.0.1', port, path, agent: false });
    gone.on('error', () => undefined);
    await new Promise((r) => setTimeout(r, 50));
    gone.destroy();
    await new Promise((r) => setTimeout(r, 50));
    open[0].end('a');
    await first;
    const next = get(port, path);
    expect(await until(() => open.length === 2)).toBe(true);
    open[1].end('c');
    expect((await next).body).toBe('c');
  });
});

test('a sandboxed iframe can read the answers the recursion proxy gives itself', async () => {
  const { port: upstream } = await listen(() => undefined);
  const app = express();
  app.use(createRecursionProxyMiddleware(`http://127.0.0.1:${upstream}`, new StreamingProxy(limits({ idleTimeoutMs: 40 }))));
  const r = await get((await listen(app)).port, '/r/blockheight', { origin: 'null' });
  expect([r.status, r.headers['access-control-allow-origin']]).toEqual([503, '*']);
});

test('a request Node cannot build is answered 502', async () => {
  const app = express();
  app.use(createInscriptionAssetsProxyMiddleware('spa.example', new StreamingProxy(limits()), () => { throw new TypeError('refused by Node'); }));
  const r = await get((await listen(app)).port, '/x.js');
  expect([r.status, r.body]).toEqual([502, 'inscription-assets proxy error']);
});

describe('the exchange itself', () => {
  const req = { method: 'GET', originalUrl: '/x', headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;

  /** A response whose client takes `ms` for every chunk. */
  function slowClient(ms: number): { res: Response; got: () => string } {
    let got = '';
    const res = new Writable({ write: (chunk, _enc, done) => { got += chunk; setTimeout(done, ms); } });
    Object.assign(res, { headersSent: false, writeHead: () => { Object.assign(res, { headersSent: true }); } });
    return { res: res as unknown as Response, got: () => got };
  }

  test('the client is still reading after the upstream has sent everything: it is not cut', async () => {
    const { port } = await listen((_req, res) => { res.end('all of it'); });
    const { res, got } = slowClient(150);
    new StreamingProxy(limits({ idleTimeoutMs: 40 })).stream('assets', req, res, {
      label: 'x', open: () => http.request({ host: '127.0.0.1', port, agent: false }), responseHeaders: () => ({}),
    });
    await until(() => res.writableFinished || res.destroyed);
    expect([got(), res.writableFinished]).toEqual(['all of it', true]);
  });

  test('a client that is gone before its turn has begun: the upstream is not asked, and no place stays taken', async () => {
    const { res } = slowClient(0);
    const proxy = new StreamingProxy(limits());
    const open = jest.fn();
    proxy.stream('assets', req, res, { label: 'x', open, responseHeaders: () => ({}) });
    expect(proxy.limiter.active('assets')).toBe(1);
    res.emit('close');
    await new Promise((r) => setTimeout(r, 10));
    expect(open).not.toHaveBeenCalled();
    expect(proxy.limiter.active('assets')).toBe(0);
  });
});
