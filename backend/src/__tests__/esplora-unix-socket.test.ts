import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { createElectrsProxyMiddleware } from '../electrs-proxy-middleware';
import { makeEsploraFetch } from '../api/_ordpool/esplora-fetch';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({
  __esModule: true,
  attachIsOtsCommit: jest.fn((tx: unknown) => tx),
}));

// An Esplora server that listens on a unix socket only, as rbitcoin does with
// `--esplora-listen <path>`. It records every request it receives.
type Seen = { method: string, url: string, host: string | undefined, body: string };

function startSocketEsplora(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void): Promise<{ server: http.Server, socketPath: string, seen: Seen[], dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esplora-sock-'));
  const socketPath = path.join(dir, 'esplora');
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method || '', url: req.url || '', host: req.headers.host, body });
      handler(req, res, body);
    });
  });
  return new Promise((resolve) => server.listen(socketPath, () => resolve({ server, socketPath, seen, dir })));
}

function close(server: http.Server, dir?: string): Promise<void> {
  return new Promise((resolve) => server.close(() => {
    if (dir) { fs.rmSync(dir, { recursive: true, force: true }); }
    resolve();
  }));
}

function get(url: string): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

describe('electrs proxy over a unix socket', () => {
  test('streams /api/* to the socket with the /api prefix stripped', async () => {
    const esplora = await startSocketEsplora((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('113');
    });
    const app = express();
    // The TCP base URL points at a closed port: only the socket can answer.
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:1', () => undefined, esplora.socketPath));
    const server = http.createServer(app);
    // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    try {
      const r = await get(`http://127.0.0.1:${port}/api/block-height/113`);
      expect(r).toEqual({ status: 200, body: '113' });
      expect(esplora.seen).toEqual([{ method: 'GET', url: '/block-height/113', host: 'localhost', body: '' }]);
    } finally {
      await close(server);
      await close(esplora.server, esplora.dir);
    }
  });

  test('still answers /api/internal/* with 403 and never reaches the socket', async () => {
    const esplora = await startSocketEsplora((_req, res) => { res.end('leaked'); });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware('http://127.0.0.1:1', () => undefined, esplora.socketPath));
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    try {
      const r = await get(`http://127.0.0.1:${port}/api/internal/mempool/txs`);
      expect(r.status).toBe(403);
      expect(esplora.seen).toEqual([]);
    } finally {
      await close(server);
      await close(esplora.server, esplora.dir);
    }
  });
});

describe('makeEsploraFetch', () => {
  const baseUrl = 'http://127.0.0.1:1';

  test('sends a request under the base URL to the socket and returns its status and JSON', async () => {
    const esplora = await startSocketEsplora((req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: req.url }));
    });
    const globalFetch = jest.fn();
    try {
      const f = makeEsploraFetch({ baseUrl, socketPath: esplora.socketPath }, globalFetch as unknown as typeof fetch);
      const res = await f(`${baseUrl}/tx/abcd`, { headers: { Accept: 'application/json' } });
      expect(res.status).toBe(404);
      expect(res.ok).toBe(false);
      expect(await res.json()).toEqual({ path: '/tx/abcd' });
      expect(esplora.seen).toEqual([{ method: 'GET', url: '/tx/abcd', host: 'localhost', body: '' }]);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      await close(esplora.server, esplora.dir);
    }
  });

  test('sends a POST body to the socket', async () => {
    const esplora = await startSocketEsplora((_req, res, body) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`got ${body}`);
    });
    try {
      const f = makeEsploraFetch({ baseUrl, socketPath: esplora.socketPath });
      const res = await f(`${baseUrl}/tx`, { method: 'POST', body: '0200beef' });
      expect(await res.text()).toBe('got 0200beef');
      expect(esplora.seen[0].method).toBe('POST');
      expect(esplora.seen[0].url).toBe('/tx');
    } finally {
      await close(esplora.server, esplora.dir);
    }
  });

  test('sends a request to any other host to the global fetch', async () => {
    const answer = new Response('calendar', { status: 200 });
    const globalFetch = jest.fn().mockResolvedValue(answer);
    const f = makeEsploraFetch({ baseUrl, socketPath: '/nonexistent/socket' }, globalFetch as unknown as typeof fetch);
    const res = await f('https://alice.btc.calendar.opentimestamps.org/', { headers: { Accept: 'application/json' } });
    expect(res).toBe(answer);
    expect(globalFetch).toHaveBeenCalledWith('https://alice.btc.calendar.opentimestamps.org/', { headers: { Accept: 'application/json' } });
  });

  test('a URL that only shares a prefix with the base URL is not the base URL', async () => {
    const globalFetch = jest.fn().mockResolvedValue(new Response('x'));
    const f = makeEsploraFetch({ baseUrl, socketPath: '/nonexistent/socket' }, globalFetch as unknown as typeof fetch);
    await f(`${baseUrl}0/tx/abcd`);
    expect(globalFetch).toHaveBeenCalledWith(`${baseUrl}0/tx/abcd`, undefined);
  });

  test('without a socket every request goes to the global fetch', async () => {
    const globalFetch = jest.fn().mockResolvedValue(new Response('x'));
    const f = makeEsploraFetch({ baseUrl, socketPath: null }, globalFetch as unknown as typeof fetch);
    await f(`${baseUrl}/tx/abcd`);
    expect(globalFetch).toHaveBeenCalledWith(`${baseUrl}/tx/abcd`, undefined);
  });

  test('an abort rejects a request the socket server never answers', async () => {
    const esplora = await startSocketEsplora(() => { /* never answers */ });
    try {
      const f = makeEsploraFetch({ baseUrl, socketPath: esplora.socketPath });
      const ctrl = new AbortController();
      const pending = f(`${baseUrl}/blocks/tip/height`, { signal: ctrl.signal });
      ctrl.abort(new Error('timed out'));
      await expect(pending).rejects.toThrow('timed out');
    } finally {
      esplora.server.closeAllConnections();
      await close(esplora.server, esplora.dir);
    }
  });
});
