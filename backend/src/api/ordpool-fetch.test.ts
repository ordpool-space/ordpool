import * as http from 'http';
import { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import { fetchWithTimeout } from './ordpool-fetch';

describe('fetchWithTimeout', () => {
  let server: http.Server;
  let base: string;
  let asked: string[];
  let closed: Promise<void>;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      closed = new Promise((resolve) => res.on('close', resolve));
      switch (req.url) {
        case '/ok': res.writeHead(201, { 'x-kind': 'ok' }); res.end('hello'); break;
        case '/none': res.writeHead(204); res.end(); break;
        case '/gzip': res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(gzipSync(Buffer.alloc(100_000, 'a'))); break;
        case '/no-headers': break;
        case '/silent': res.writeHead(200); res.write('a'); break;
        case '/trickle': { res.writeHead(200); const t = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(t)); break; }
        case '/301': case '/302': case '/307': case '/308': res.writeHead(Number(req.url.slice(1)), { location: '/ok' }); res.end(); break;
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => { asked = []; });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  const LIMITS = { timeoutMs: 5000, maxBytes: 100_000 };

  it('returns status, headers and the whole body', async () => {
    const res = await fetchWithTimeout(`${base}/ok`, {}, LIMITS);
    expect([res.status, res.headers.get('x-kind'), await res.text()]).toEqual([201, 'ok', 'hello']);
    const none = await fetchWithTimeout(`${base}/none`, {}, LIMITS);
    expect([none.status, await none.text()]).toEqual([204, '']);
  });

  it.each(['/no-headers', '/silent', '/trickle'])('ends at the deadline and closes the connection: %s', async (path) => {
    const start = Date.now();
    await expect(fetchWithTimeout(base + path, {}, { ...LIMITS, timeoutMs: 200 })).rejects.toThrow('no complete answer within 200 ms');
    expect(Date.now() - start).toBeLessThan(2000);
    await closed;
  });

  it('counts the bytes after decompression', async () => {
    const res = await fetchWithTimeout(`${base}/gzip`, {}, LIMITS);
    expect([(await res.arrayBuffer()).byteLength, res.headers.get('content-encoding')]).toEqual([100_000, null]);
    await expect(fetchWithTimeout(`${base}/gzip`, {}, { ...LIMITS, maxBytes: 99_999 })).rejects.toThrow('the answer is larger than 99999 bytes');
  });

  it('closes the connection of an answer that is too large', async () => {
    await expect(fetchWithTimeout(`${base}/trickle`, {}, { ...LIMITS, maxBytes: 3 })).rejects.toThrow('the answer is larger than 3 bytes');
    await closed;
  });

  it.each([301, 302, 307, 308])('asks only the address it was given: %s', async (status) => {
    for (const method of ['GET', 'POST']) {
      asked = [];
      await expect(fetchWithTimeout(`${base}/${status}`, { method, body: method === 'POST' ? 'x' : undefined }, LIMITS)).rejects.toThrow();
      expect(asked).toEqual([`${method} /${status}`]);
    }
  });
});
