import express, { Express } from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { createRecursionProxyMiddleware, isLoopbackAddress, isRecursionPath, visitorIpToForward } from '../recursion-proxy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));

function listen(handler: http.RequestListener | Express): Promise<{ server: http.Server, url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function request(url: string, opts: http.RequestOptions = {}): Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, opts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('isRecursionPath', () => {
  test('the /r namespace and the plain-text endpoints, nothing else', () => {
    for (const p of ['/r/blockheight', '/r/sat/1/at/-1', '/blockheight', '/blocktime', '/blockhash', '/blockhash/800000']) {
      expect(isRecursionPath(p)).toBe(true);
    }
    for (const p of ['/r', '/blockheights', '/blocktime/1', '/blockhashes', '/content/abci0', '/api/v1/blocks', '/status']) {
      expect(isRecursionPath(p)).toBe(false);
    }
  });
});

describe('the visitor IP passed on to the ord instance', () => {
  test('loopback peers, IPv4, IPv6 and IPv4-mapped', () => {
    for (const a of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) { expect(isLoopbackAddress(a)).toBe(true); }
    for (const a of [undefined, '', '10.0.0.1', '192.168.178.139', '::ffff:10.0.0.1', '2001:db8::1', '128.0.0.1', 'localhost']) { expect(isLoopbackAddress(a)).toBe(false); }
  });

  test('cf-connecting-ip only from a loopback peer and only as one IP address', () => {
    expect(visitorIpToForward('127.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
    expect(visitorIpToForward('::1', ' 2001:db8::7 ')).toBe('2001:db8::7');
    // A peer that is not the tunnel cannot choose the IP it is counted as.
    expect(visitorIpToForward('198.51.100.1', '203.0.113.7')).toBeNull();
    expect(visitorIpToForward(undefined, '203.0.113.7')).toBeNull();
    for (const bad of [undefined, '', 'unknown', '203.0.113.7, 10.0.0.1', '203.0.113.7:443', ['203.0.113.7']]) {
      expect(visitorIpToForward('127.0.0.1', bad)).toBeNull();
    }
  });
});

describe('recursion endpoints, answered from the ord instance', () => {
  type Seen = { method: string, url: string, accept: string | undefined, acceptEncoding: string | undefined, visitorIp?: string | string[] };

  async function startOrd(): Promise<{ server: http.Server, url: string, seen: Seen[] }> {
    const seen: Seen[] = [];
    const ord = await listen((req, res) => {
      seen.push({ method: req.method || '', url: req.url || '', accept: req.headers.accept, acceptEncoding: req.headers['accept-encoding'], ...(req.headers['cf-connecting-ip'] !== undefined ? { visitorIp: req.headers['cf-connecting-ip'] } : {}) });
      if (req.url === '/r/blockheight' || req.url === '/blockheight') {
        res.writeHead(200, {
          'content-type': 'text/plain;charset=utf-8', 'cache-control': 'no-store',
          'access-control-allow-origin': 'https://somewhere.example', 'set-cookie': 'x=1', 'x-internal': 'y',
        });
        res.end('925000');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/html;charset=utf-8' });
      res.end('not found');
    });
    return { ...ord, seen };
  }

  async function startApp(ordUrl: string): Promise<{ server: http.Server, url: string }> {
    const app = express();
    app.use(createRecursionProxyMiddleware(ordUrl));
    app.get('/status', (_req, res) => { res.send('backend status'); });
    return listen(app);
  }

  test('a sandboxed iframe (Origin: null) reads /r/blockheight with the ord instance status, type and caching', async () => {
    const ord = await startOrd();
    const app = await startApp(ord.url);
    try {
      for (const path of ['/r/blockheight', '/blockheight']) {
        const r = await request(`${app.url}${path}`, { headers: { origin: 'null', accept: '*/*', 'accept-encoding': 'gzip' } });
        expect(r.status).toBe(200);
        expect(r.body).toBe('925000');
        expect(r.headers['content-type']).toBe('text/plain;charset=utf-8');
        expect(r.headers['cache-control']).toBe('no-store');
        expect(r.headers['access-control-allow-origin']).toBe('*');
        expect(r.headers['set-cookie']).toBeUndefined();
        expect(r.headers['x-internal']).toBeUndefined();
      }
      expect(ord.seen).toEqual([
        { method: 'GET', url: '/r/blockheight', accept: '*/*', acceptEncoding: 'identity' },
        { method: 'GET', url: '/blockheight', accept: '*/*', acceptEncoding: 'identity' },
      ]);
    } finally {
      await close(app.server);
      await close(ord.server);
    }
  });

  test('the visitor IP from the tunnel goes along; a malformed one and none stay away', async () => {
    const ord = await startOrd();
    const app = await startApp(ord.url);
    try {
      // The test client connects over loopback, as cloudflared does.
      await request(`${app.url}/r/blockheight`, { headers: { 'cf-connecting-ip': '203.0.113.7' } });
      await request(`${app.url}/r/blockheight`, { headers: { 'cf-connecting-ip': 'not-an-ip' } });
      await request(`${app.url}/r/blockheight`);
      expect(ord.seen.map((s) => s.visitorIp)).toEqual(['203.0.113.7', undefined, undefined]);
    } finally {
      await close(app.server);
      await close(ord.server);
    }
  });

  test('an ord 404 stays a 404 and is not a redirect', async () => {
    const ord = await startOrd();
    const app = await startApp(ord.url);
    try {
      const r = await request(`${app.url}/r/inscription/nope`, { headers: { origin: 'null' } });
      expect(r.status).toBe(404);
      expect(r.headers['location']).toBeUndefined();
      expect(r.headers['access-control-allow-origin']).toBe('*');
    } finally {
      await close(app.server);
      await close(ord.server);
    }
  });

  test('a dot segment cannot reach a non-recursion endpoint of the ord instance', async () => {
    const ord = await startOrd();
    const app = await startApp(ord.url);
    try {
      // `path` is sent as written; a URL string would be normalized by the client.
      const r = await request(app.url, { path: '/r/../status' });
      // Not forwarded: Express matches the raw path, so nothing else answers it either.
      expect(r.status).toBe(404);
      expect(ord.seen).toEqual([]);
    } finally {
      await close(app.server);
      await close(ord.server);
    }
  });

  test('other paths and methods are not forwarded', async () => {
    const ord = await startOrd();
    const app = await startApp(ord.url);
    try {
      await request(`${app.url}/status`);
      await request(`${app.url}/blockheights`);
      await request(`${app.url}/r/blockheight`, { method: 'POST' });
      expect(ord.seen).toEqual([]);
    } finally {
      await close(app.server);
      await close(ord.server);
    }
  });

  test('an unreachable ord instance answers 502, still readable by the iframe', async () => {
    // Port 1 is privileged: no test process can bind it, so nothing answers.
    // A closed ephemeral port can be handed to a parallel test file's server.
    const app = await startApp('http://127.0.0.1:1');
    try {
      const r = await request(`${app.url}/r/blockheight`, { headers: { origin: 'null' } });
      expect(r.status).toBe(502);
      expect(r.headers['access-control-allow-origin']).toBe('*');
    } finally {
      await close(app.server);
    }
  });
});
