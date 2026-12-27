import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { EsploraProxyLimiter, EsploraProxyLimitsConfig } from '../api/_ordpool/esplora-proxy-limits';
import { createElectrsProxyMiddleware, isTxHexListBody, MAX_PROXIED_BODY_BYTES, txHexOf } from '../electrs-proxy-middleware';

jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: <T>(tx: T): T => tx }));

// The coinbase of the Bitcoin genesis block, as `getrawtransaction` prints it.
const TX = '01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000';

const ONE = 'expected a transaction in hex';
const LIST = 'expected a JSON array of transactions in hex';

const servers: http.Server[] = [];
function listen(handler: http.RequestListener): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}
afterEach(async () => {
  // Spies first: with a spy still on the fake setTimeout, useRealTimers() deletes the global instead of putting the real one back.
  jest.restoreAllMocks();
  jest.useRealTimers();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
});

const DEADLINE = 1000;

/** The proxy in front of a server that notes each request and answers 200 with a txid. */
async function startProxy() {
  const seen: string[] = [];
  const framing: Array<[string | undefined, string | undefined]> = [];
  const logged: string[] = [];
  const upstream = await listen((req, res) => {
    const chunks: Buffer[] = [];
    framing.push([req.headers['content-length'], req.headers['transfer-encoding']]);
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => { seen.push(`${req.url} ${Buffer.concat(chunks).toString()}`); res.end('ab'.repeat(32)); });
  });
  const slots = { concurrency: 1, perClient: 1, maxWaitMs: 100, maxQueue: 100 };
  const limits: EsploraProxyLimitsConfig = {
    classes: { address: slots, tx: slots, block: slots, broadcast: slots },
    retryAfterS: 5, upstreamTimeoutMs: DEADLINE, statsIntervalMs: 0,
  };
  const limiter = new EsploraProxyLimiter(limits.classes);
  const app = express();
  app.use('/api', createElectrsProxyMiddleware(upstream, (endpoint) => { logged.push(endpoint); }, null, limits, limiter));
  return { url: `${await listen(app)}/api`, seen, framing, logged, limiter };
}

interface Answer { status: number; body: string; retryAfter?: string }

function open(url: string, onAnswer: (a: Answer) => void, onError: (e: Error) => void = () => undefined): http.ClientRequest {
  const req = http.request(url, { method: 'POST', agent: false }, (res) => {
    let body = '';
    res.on('data', (c: Buffer) => { body += c.toString(); });
    res.on('end', () => onAnswer({ status: res.statusCode || 0, body, retryAfter: res.headers['retry-after'] }));
  });
  req.on('error', onError);
  return req;
}

const post = (url: string, body: string | Buffer): Promise<Answer> => new Promise((resolve, reject) => { open(url, resolve, reject).end(body); });

/** Wait until `cond` holds, by event-loop turns, which fake timers leave alone. */
async function settle(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 20_000 && !cond(); i++) { await new Promise((r) => setImmediate(r)); }
  if (!cond()) { throw new Error(`not reached: ${what}`); }
}

describe('the body of POST /tx', () => {
  test.each([
    ['a transaction', TX],
    ['a trailing newline', `${TX}\n`],
    ['whitespace on both sides', ` \r\n\t${TX}\t\r\n `],
    ['vertical tabs and form feeds on both sides', `\v\f${TX}\f\v`],
    ['double quotes around it', `"${TX}"`],
    ['whitespace around double quotes', `\n"${TX}"\n`],
  ])('%s: exactly the hex is sent on and the answer reaches the broadcast log', async (_name, body) => {
    const { url, seen, framing, logged } = await startProxy();
    expect(await post(`${url}/tx`, body)).toEqual({ status: 200, body: 'ab'.repeat(32) });
    expect(seen).toEqual([`/tx ${TX}`]);
    expect(framing).toEqual([[String(TX.length), undefined]]);
    expect(logged).toEqual(['tx']);
  });

  test('upper-case hex keeps its case', async () => {
    const { url, seen } = await startProxy();
    expect((await post(`${url}/tx`, TX.toUpperCase())).status).toBe(200);
    expect(seen).toEqual([`/tx ${TX.toUpperCase()}`]);
  });

  test.each([
    ['with Content-Length', { 'content-length': String(TX.length + 2) }],
    ['chunked', { 'transfer-encoding': 'chunked' }],
  ])('sent %s: the length sent on is that of the hex, without transfer-encoding', async (_name, headers) => {
    const { url, seen, framing } = await startProxy();
    const status = await new Promise((resolve, reject) => {
      const req = http.request(`${url}/tx`, { method: 'POST', agent: false, headers }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.write(`${TX.slice(0, 50)}`);
      req.end(`${TX.slice(50)}\r\n`);
    });
    expect(status).toBe(200);
    expect(seen).toEqual([`/tx ${TX}`]);
    expect(framing).toEqual([[String(TX.length), undefined]]);
  });

  test.each([
    ['empty', ''],
    ['only whitespace', ' \n'],
    ['only quotes', '""'],
    ['an odd number of digits', TX.slice(1)],
    ['a control character inside', `${TX.slice(0, 10)}\u0000${TX.slice(10)}`],
    ['a line break inside', `${TX.slice(0, 10)}\n${TX.slice(10)}`],
    ['a control character in front', `\u0001${TX}`],
    ['a control character behind', `${TX}\u001b`],
    ['a letter beyond f', `${TX.slice(2)}0g`],
    ['a 0x prefix', `0x${TX}`],
    ['bytes instead of text', Buffer.from(TX, 'hex')],
    ['a JSON array', JSON.stringify([TX])],
  ])('%s: 400, nothing is sent on, nothing is logged, the slot is free', async (_name, body) => {
    const { url, seen, logged, limiter } = await startProxy();
    expect(await post(`${url}/tx`, body)).toEqual({ status: 400, body: ONE });
    await settle(() => limiter.active('broadcast') === 0, 'the slot free');
    expect([seen, logged]).toEqual([[], []]);
    expect((await post(`${url}/tx`, TX)).status).toBe(200);
  });
});

describe.each(['/txs/test', '/txs/package'])('the body of POST %s', (route) => {
  test.each([
    ['one transaction', JSON.stringify([TX])],
    ['two transactions, with whitespace in the JSON', ` [ "${TX}",\n "${TX}" ]\n`],
    ['an empty array, which is the server\'s to judge', '[]'],
  ])('%s: sent on unchanged', async (_name, body) => {
    const { url, seen, logged } = await startProxy();
    expect((await post(url + route, body)).status).toBe(200);
    expect(seen).toEqual([`${route} ${body}`]);
    expect(logged).toEqual(route === '/txs/package' ? ['package'] : []);
  });

  test.each([
    ['empty', ''],
    ['not JSON', TX],
    ['a string', JSON.stringify(TX)],
    ['an object', JSON.stringify({ 0: TX })],
    ['null', 'null'],
    ['a number entry', `["${TX}",1234]`],
    ['a null entry', `["${TX}",null]`],
    ['a nested array', JSON.stringify([[TX]])],
    ['an object entry', JSON.stringify([{ hex: TX }])],
    ['an empty entry', JSON.stringify([TX, ''])],
    ['an entry with an odd number of digits', JSON.stringify([TX, TX.slice(1)])],
    ['an entry with an escaped control character', JSON.stringify([TX, `${TX}\u0000`])],
    ['an entry with whitespace around it', JSON.stringify([`${TX}\n`])],
  ])('%s: 400, nothing is sent on, nothing is logged', async (_name, body) => {
    const { url, seen, logged } = await startProxy();
    expect(await post(url + route, body)).toEqual({ status: 400, body: LIST });
    expect([seen, logged]).toEqual([[], []]);
  });
});

describe('while a transaction body arrives', () => {
  test('the server is asked only once the body is complete', async () => {
    const { url, seen, limiter } = await startProxy();
    let answer: Answer | null = null;
    const req = open(`${url}/tx`, (a) => { answer = a; });
    req.write(TX.slice(0, 7));
    await settle(() => limiter.active('broadcast') === 1, 'the slot taken');
    for (let i = 0; i < 500; i++) { await new Promise((r) => setImmediate(r)); }
    expect(seen).toEqual([]);
    req.end(TX.slice(7));
    await settle(() => answer !== null, 'the answer');
    expect(seen).toEqual([`/tx ${TX}`]);
  });

  test('a client that leaves frees the slot and nothing is sent on', async () => {
    const { url, seen, limiter } = await startProxy();
    const req = open(`${url}/tx`, () => undefined);
    req.write(TX);
    await settle(() => limiter.active('broadcast') === 1, 'the slot taken');
    req.destroy();
    await settle(() => limiter.active('broadcast') === 0, 'the slot free');
    expect(seen).toEqual([]);
  });

  test('a client that sends headers and no body gets 503 at the deadline, not before, and the slot is free', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { url, seen, limiter } = await startProxy();
    let answer: Answer | null = null;
    const req = open(`${url}/tx`, (a) => { answer = a; });
    req.flushHeaders();
    await settle(() => limiter.active('broadcast') === 1, 'the slot taken');
    jest.advanceTimersByTime(DEADLINE - 1);
    for (let t = 0; t < 200; t++) { await new Promise((r) => setImmediate(r)); }
    expect(answer).toBeNull();
    jest.advanceTimersByTime(1);
    await settle(() => answer !== null, 'the 503');
    expect(answer).toEqual({ status: 503, body: 'upstream timeout', retryAfter: '5' });
    await settle(() => limiter.active('broadcast') === 0, 'the slot free');
    expect(seen).toEqual([]);
    req.destroy();
  });

  test('a client that falls silent gets 503 at the deadline and the slot is free; one that keeps sending does not', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { url, seen, limiter } = await startProxy();
    const timers = jest.spyOn(global, 'setTimeout');
    const armed = (): number => timers.mock.calls.filter(([, ms]) => ms === DEADLINE).length;
    let answer: Answer | null = null;
    const req = open(`${url}/tx`, (a) => { answer = a; });
    for (let i = 0; i < 4; i++) { // 4 x 999 ms, past 3 deadlines
      const before = armed();
      req.write('02');
      await settle(() => armed() > before && limiter.active('broadcast') === 1, `part ${i}`);
      for (let t = 0; t < 200; t++) { await new Promise((r) => setImmediate(r)); }
      jest.advanceTimersByTime(DEADLINE - 1);
      for (let t = 0; t < 200; t++) { await new Promise((r) => setImmediate(r)); }
      expect(answer).toBeNull();
    }
    jest.advanceTimersByTime(1);
    await settle(() => answer !== null, 'the 503');
    expect(answer).toEqual({ status: 503, body: 'upstream timeout', retryAfter: '5' });
    await settle(() => limiter.active('broadcast') === 0, 'the slot free');
    expect(seen).toEqual([]);
    req.destroy();
  });
});

describe('a body at the size limit', () => {
  test('is judged in linear time, whatever it is made of', () => {
    const quotes = `a${'"'.repeat(MAX_PROXIED_BODY_BYTES - 2)}a`;
    const start = process.hrtime.bigint();
    expect(txHexOf(quotes)).toBeNull();
    expect(txHexOf(`a${' '.repeat(MAX_PROXIED_BODY_BYTES - 2)}a`)).toBeNull();
    expect(txHexOf('ab'.repeat(MAX_PROXIED_BODY_BYTES / 2))?.length).toBe(MAX_PROXIED_BODY_BYTES);
    expect(isTxHexListBody('['.repeat(MAX_PROXIED_BODY_BYTES))).toBe(false);
    // A quadratic check would need hours for a body of this size.
    expect(Number(process.hrtime.bigint() - start) / 1e9).toBeLessThan(10);
  });
});
