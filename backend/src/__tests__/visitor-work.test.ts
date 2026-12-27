import * as http from 'http';
import express from 'express';
import { AddressInfo } from 'net';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));

import config from '../config';
import ElectrsApi from '../api/bitcoin/esplora-api';
import { ContentReader } from '../api/_ordpool/content-reading';
import { esploraFetch } from '../api/_ordpool/esplora-fetch';
import { esploraClientContext, EsploraProxyLimiter, esploraVisitorSlot, withEsploraSlot } from '../api/_ordpool/esplora-proxy-limits';
import { fetchForCaller, isForVisitor, runForVisitor, SharedVisitorWork, VISITOR_FETCH, visitorHasLeft, VisitorWork } from '../api/_ordpool/visitor-work';

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await wait(5);
  }
}
const LIMITS = { concurrency: 4, perClient: 2, maxWaitMs: 1000, maxQueue: 10 };
const newLimiter = (): EsploraProxyLimiter => new EsploraProxyLimiter({ address: LIMITS, tx: LIMITS, block: LIMITS, broadcast: LIMITS });

describe('Esplora requests for a visitor', () => {
  let esplora: http.Server;
  let mode: 'silent' | 'trickling' | 'slow' = 'silent';
  let open = 0;
  let api: ElectrsApi;
  const saved = { maxMs: VISITOR_FETCH.maxMs, ...config.ESPLORA };

  beforeAll(async () => {
    esplora = http.createServer((req, res) => {
      open++;
      res.on('close', () => { open--; });
      if (mode === 'silent') { return; }
      if (mode === 'slow') { setTimeout(() => res.end('"done"'), 250); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      const timer = setInterval(() => res.write(' '), 10);
      res.on('close', () => clearInterval(timer));
    });
    await new Promise<void>((r) => esplora.listen(0, '127.0.0.1', () => r()));
    config.ESPLORA.REST_API_URL = `http://127.0.0.1:${(esplora.address() as AddressInfo).port}`;
    config.ESPLORA.UNIX_SOCKET_PATH = null as any;
    config.ESPLORA.REQUEST_TIMEOUT = 60_000;
    api = new ElectrsApi();
  });
  afterAll(async () => {
    Object.assign(config.ESPLORA, saved);
    VISITOR_FETCH.maxMs = saved.maxMs;
    esplora.closeAllConnections();
    await new Promise((r) => esplora.close(r));
  });
  beforeEach(() => { VISITOR_FETCH.maxMs = 150; });
  afterEach(() => until(() => open === 0, 'Esplora is rid of every request'));

  test('30 seconds in all', () => { expect(saved.maxMs).toBe(30_000); });

  test.each(['silent', 'trickling'] as const)('a %s Esplora: the request is cut off after its total duration and the slot is free', async (m) => {
    mode = m;
    for (const ask of [() => api.$getBlockHash(1), () => api.$getRawTransactions(['ab']), () => esploraFetch(config.ESPLORA.REST_API_URL + '/tx/ab').then((r) => r.text())]) {
      const limiter = newLimiter();
      const started = Date.now();
      await expect(withEsploraSlot<unknown>('tx', 'a visitor', ask, limiter)).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(1000);
      expect(limiter.active('tx')).toBe(0);
    }
  });

  test('a request cut off for its visitor is no failure of the host', async () => {
    mode = 'silent';
    VISITOR_FETCH.maxMs = 20;
    const host = (api as any).failoverRouter.activeHost;
    host.failures = 0;
    await expect(withEsploraSlot('tx', 'a visitor', () => api.$getBlockHash(1), newLimiter())).rejects.toThrow('canceled');
    expect(host.failures).toBe(0);
    config.ESPLORA.REQUEST_TIMEOUT = 20;
    await expect(api.$getBlockHash(1)).rejects.toThrow('timeout');
    config.ESPLORA.REQUEST_TIMEOUT = 60_000;
    expect(host.failures).toBe(1);
  });

  test('the own work of the backend keeps the configured timeout only', async () => {
    mode = 'slow';
    await expect(api.$getBlockHash(1)).resolves.toBe('done');
    await expect(esploraFetch(config.ESPLORA.REST_API_URL + '/tx/ab').then((r) => r.text())).resolves.toBe('"done"');
  });

  test('a content request is cut off when its place is given back, before the duration of the request itself', async () => {
    mode = 'trickling';
    VISITOR_FETCH.maxMs = 60_000;
    const reader = new ContentReader({ ...LIMITS, maxHoldMs: 100 });
    const limiter = newLimiter();
    const result = await new Promise((resolve) => esploraClientContext({ headers: {}, socket: {} } as any, { destroyed: false } as any, () => {
      reader.read(() => withEsploraSlot('tx', 'a visitor', () => api.$getRawTransaction('ab'), limiter), () => 'read').then(resolve, resolve);
    }));
    expect(String(result)).toContain('took longer than 100 ms');
    await until(() => open === 0, 'the request is cut off');
    // The server sees the end of the connection before the client gives its slot back.
    await until(() => limiter.active('tx') === 0, 'the slot is free');
  });

  test('a closed connection frees the slot once its last request to Esplora has ended', async () => {
    mode = 'silent';
    VISITOR_FETCH.maxMs = 400;
    const limiter = newLimiter();
    let left: boolean | undefined;
    const app = express();
    app.get('/', esploraVisitorSlot('block', limiter), (req, res) => {
      api.$getBlockHash(1).catch(() => { left = visitorHasLeft(); });
      void res;
    });
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const req = http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port });
    req.on('error', () => undefined);
    await until(() => open === 1, 'the request is under way');
    req.destroy();
    await wait(100);
    expect(limiter.active('block')).toBe(1);
    await until(() => left !== undefined, 'the request has ended');
    expect([left, limiter.active('block')]).toEqual([true, 0]);
    await new Promise((r) => server.close(r));
  });
});

describe('work for a visitor', () => {
  test('inner work is under the signal and the visitor of the outer one', async () => {
    let outer!: AbortController, inner!: AbortController;
    let gone = false;
    const both = (): Promise<AbortSignal> => runForVisitor(new VisitorWork(outer.signal, () => gone), () => runForVisitor(new VisitorWork(inner.signal), async () => {
      expect([isForVisitor(), visitorHasLeft()]).toEqual([true, false]);
      gone = true;
      expect(visitorHasLeft()).toBe(true);
      return fetchForCaller(async (s) => s!);
    }));
    for (const end of [(): void => outer.abort(), (): void => inner.abort()]) {
      gone = false;
      outer = new AbortController();
      inner = new AbortController();
      const signal = await both();
      expect(signal.aborted).toBe(false);
      end();
      expect(signal.aborted).toBe(true);
    }
    expect([isForVisitor(), visitorHasLeft()]).toEqual([false, false]);
  });

  test('visitors share what they ask for at the same time, nothing is kept, a failure is everybody\'s', async () => {
    const shared = new SharedVisitorWork();
    let calls = 0;
    const ask = (key: string, fail = false): Promise<number> => runForVisitor(new VisitorWork(), () => shared.run(key, async () => { const n = ++calls; await wait(5); if (fail) { throw new Error('no'); } return n; }));
    expect(await Promise.all([ask('a'), ask('a'), ask('b')])).toEqual([1, 1, 2]);
    expect(await ask('a')).toBe(3);
    expect((await Promise.allSettled([ask('a', true), ask('a', true)])).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(4);
    expect(await ask('a')).toBe(5);
  });

  test('the own work of the backend joins nobody', async () => {
    const shared = new SharedVisitorWork();
    const compute = jest.fn(async () => { await wait(5); });
    await Promise.all([runForVisitor(new VisitorWork(), () => shared.run('a', compute)), shared.run('a', compute), shared.run('a', compute)]);
    expect(compute).toHaveBeenCalledTimes(3);
  });
});
