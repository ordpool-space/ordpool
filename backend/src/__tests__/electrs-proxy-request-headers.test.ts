import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { createElectrsProxyMiddleware, upstreamHeaders } from '../electrs-proxy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: jest.fn((tx) => tx) }));

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

const servers: http.Server[] = [];

function listen(handler: http.RequestListener): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

/** The proxy in front of a server that notes what reaches it and answers 200 "ok". */
async function startProxy(): Promise<{ port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const upstream = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method || '', url: req.url || '', headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.end('ok');
    });
  });
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(`http://127.0.0.1:${upstream}`, () => undefined, null));
  return { port: await listen(app), seen };
}

/** Sends `raw` as it stands and resolves with everything the server answers until it closes. */
function sendRaw(port: number, lines: string[], body = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write([...lines, 'Host: a', 'Connection: close', '', ''].join('\r\n') + body));
    let answer = '';
    socket.setTimeout(3000, () => { socket.destroy(); resolve(answer || 'no answer'); });
    socket.on('data', (c) => { answer += c.toString(); });
    socket.on('close', () => resolve(answer));
    socket.on('error', reject);
  });
}

const statuses = (answer: string): string[] => answer.match(/^HTTP\/1\.1 \d+/gm) ?? [answer];

afterEach(async () => {
  jest.restoreAllMocks();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
});

describe('request headers that concern only one connection', () => {
  test('are not sent on, the ones about the body are', () => {
    const sent = upstreamHeaders({
      host: 'visitor', trailer: 'x', te: 'trailers', expect: '100-continue', 'keep-alive': 'timeout=5',
      'proxy-connection': 'keep-alive', upgrade: 'h2c', 'transfer-encoding': 'chunked', 'content-length': '3',
      'content-type': 'text/plain', accept: '*/*',
    }, 'upstream', false);
    expect(sent).toEqual({ host: 'upstream', 'transfer-encoding': 'chunked', 'content-length': '3', 'content-type': 'text/plain', accept: '*/*' });
  });

  test('a GET with Trailer is answered', async () => {
    const { port, seen } = await startProxy();
    expect(statuses(await sendRaw(port, ['GET /api/blocks/tip/height HTTP/1.1', 'Trailer: x']))).toEqual(['HTTP/1.1 200']);
    expect(seen.map((s) => [s.url, s.headers.trailer])).toEqual([['/blocks/tip/height', undefined]]);
  });

  test('a GET with Trailer and Expect is answered', async () => {
    const { port, seen } = await startProxy();
    const answer = await sendRaw(port, ['GET /api/blocks/tip/height HTTP/1.1', 'Trailer: x', 'Expect: 100-continue']);
    expect(statuses(answer)).toEqual(['HTTP/1.1 100', 'HTTP/1.1 200']);
    expect(seen.map((s) => [s.headers.trailer, s.headers.expect])).toEqual([[undefined, undefined]]);
  });

  test('a POST with Trailer and Content-Length is answered, its body arrives whole', async () => {
    const { port, seen } = await startProxy();
    expect(statuses(await sendRaw(port, ['POST /api/tx HTTP/1.1', 'Trailer: x', 'Content-Length: 4'], '0200'))).toEqual(['HTTP/1.1 200']);
    expect(seen.map((s) => [s.method, s.headers['content-length'], s.body])).toEqual([['POST', '4', '0200']]);
  });

  test('a POST with a chunked body and Trailer is answered, its body arrives whole', async () => {
    const { port, seen } = await startProxy();
    const answer = await sendRaw(port, ['POST /api/tx HTTP/1.1', 'Trailer: x', 'Transfer-Encoding: chunked'], '4\r\n0200\r\n0\r\n\r\n');
    expect(statuses(answer)).toEqual(['HTTP/1.1 200']);
    expect(seen.map((s) => s.body)).toEqual(['0200']);
  });
});

describe('a message Node cannot build', () => {
  /** http.request as it is, with `step` of every request that goes to the Esplora server throwing. */
  function refuse(step: 'request' | 'write' | 'end'): void {
    // The module itself: the import above is a read-only view of it.
    const node = jest.requireActual<{ request: typeof http.request }>('http');
    const real = node.request;
    jest.spyOn(node, 'request').mockImplementation(((...args: Parameters<typeof real>) => {
      if (step === 'request') { throw new TypeError('refused by Node'); }
      const r = real(...args);
      r[step] = (() => { throw new TypeError('refused by Node'); }) as never;
      return r;
    }) as never);
  }

  test.each(['request', 'end'] as const)('on %s: that request is answered 502, the next one 200', async (step) => {
    const { port } = await startProxy();
    refuse(step);
    expect(statuses(await sendRaw(port, ['GET /api/blocks/tip/height HTTP/1.1']))).toEqual(['HTTP/1.1 502']);
    jest.restoreAllMocks();
    expect(statuses(await sendRaw(port, ['GET /api/blocks/tip/height HTTP/1.1']))).toEqual(['HTTP/1.1 200']);
  });

  test('on write: a POST is answered 502 once, the next one 200', async () => {
    const { port, seen } = await startProxy();
    refuse('write');
    expect(statuses(await sendRaw(port, ['POST /api/tx HTTP/1.1', 'Content-Length: 4'], '0200'))).toEqual(['HTTP/1.1 502']);
    expect(seen).toEqual([]);
    jest.restoreAllMocks();
    expect(statuses(await sendRaw(port, ['POST /api/tx HTTP/1.1', 'Content-Length: 4'], '0200'))).toEqual(['HTTP/1.1 200']);
  });

  test('the request is over at the Esplora server as well: its connection is closed', async () => {
    const open = new Set<net.Socket>();
    let connections = 0;
    const upstream = await listen(() => undefined);
    servers[servers.length - 1].on('connection', (socket) => {
      connections++;
      open.add(socket);
      socket.on('close', () => open.delete(socket));
    });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(`http://127.0.0.1:${upstream}`, () => undefined, null));
    const port = await listen(app);
    const node = jest.requireActual<{ request: typeof http.request }>('http');
    const real = node.request;
    jest.spyOn(node, 'request').mockImplementation(((...args: Parameters<typeof real>) => {
      const r = real(...args);
      r.end = (() => { throw new TypeError('refused by Node'); }) as never;
      return r;
    }) as never);
    const until = async (what: () => boolean): Promise<boolean> => {
      for (const end = Date.now() + 3000; !what() && Date.now() < end;) { await new Promise((r) => setTimeout(r, 5)); }
      return what();
    };
    // A GET with a body is streamed: it arrives in two parts, so end() comes after the connection.
    const client = net.connect(port, '127.0.0.1', () => client.write('GET /api/blocks/tip/height HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\n\r\n02'));
    let answer = '';
    client.on('data', (c) => { answer += c.toString(); });
    expect(await until(() => connections === 1)).toBe(true);
    client.write('00');
    expect(await until(() => answer.startsWith('HTTP/1.1 502'))).toBe(true);
    expect(await until(() => open.size === 0)).toBe(true);
    client.destroy();
  });

  test('towards the second Esplora server: 502, the next request is answered', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-'));
    const socketPath = path.join(dir, 'e.sock');
    const first = http.createServer((_req, res) => { res.statusCode = 503; res.end('scripthash totals not yet kept, seeding'); });
    servers.push(first);
    await new Promise<void>((resolve) => first.listen(socketPath, resolve));
    const second = await listen((_req, res) => { res.end('second'); });
    const app = express();
    app.use('/api', createElectrsProxyMiddleware(`http://127.0.0.1:${second}`, () => undefined, socketPath, undefined, undefined, `http://127.0.0.1:${second}`, null));
    const port = await listen(app);
    const ask = async (): Promise<string[]> => statuses(await sendRaw(port, ['GET /api/address/1BitcoinEaterAddressDontSendf59kuE HTTP/1.1']));

    const node = jest.requireActual<{ request: typeof http.request }>('http');
    const real = node.request;
    let calls = 0;
    jest.spyOn(node, 'request').mockImplementation(((...args: Parameters<typeof real>) => {
      if (++calls === 2) { throw new TypeError('refused by Node'); }
      return real(...args);
    }) as never);
    expect(await ask()).toEqual(['HTTP/1.1 502']);
    expect(calls).toBe(2);
    jest.restoreAllMocks();
    expect(await ask()).toEqual(['HTTP/1.1 200']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
