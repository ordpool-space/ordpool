import { createHash } from 'crypto';
import { hexToBytes } from 'ordpool-parser';

import { calendar, CUT_OFF, HASH, HTML, pendingBody, publishedBody, useNodeCrypto } from './ots-answers.fixture';
import { OtsPollerService } from './ots-poller.service';
import { OtsLocalCalendar, OtsLocalStamp, OtsStoreService } from './ots-store.service';

const HOUR = 60 * 60 * 1000;
const sha256 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();
/** Both hand-built bodies hash once, so the claimed Merkle root is the file hash hashed twice. */
const ROOT = sha256(sha256(hexToBytes(HASH))).reverse().toString('hex');

type Proxy = number[] | 'pending' | number;

describe('OtsPollerService checks a calendar answer before it counts', () => {
  useNodeCrypto();

  let stored: OtsLocalStamp;
  let poller: OtsPollerService;
  let asked: string[];
  /** What our upgrade proxy sends per calendar host: bytes, "pending", or an HTTP error status. */
  let proxy: Record<string, Proxy>;
  /** Merkle root per block height; a height that is missing answers 404. */
  let blocks: Record<number, string>;
  const g = globalThis as { fetch?: unknown };
  let previousFetch: unknown;

  beforeEach(() => {
    previousFetch = g.fetch;
    asked = [];
    proxy = {};
    blocks = { 7: ROOT, 8: ROOT };
    // jsdom has no fetch; these three paths are the poller's only IO
    g.fetch = jest.fn(async (url: string) => {
      const upgrade = /\/ots\/upgrade\/(\w+)\.example\/cd$/.exec(url);
      if (upgrade) {
        asked.push(upgrade[1]);
        const answer = proxy[upgrade[1]];
        if (typeof answer === 'number') return { status: answer, headers: { get: () => null } };
        if (answer === 'pending') return { status: 200, headers: { get: () => 'application/json' }, json: async () => ({ status: 'pending' }) };
        return { status: 200, headers: { get: () => 'application/vnd.opentimestamps.v1' }, arrayBuffer: async () => new Uint8Array(answer).buffer };
      }
      const height = /\/api\/block-height\/(\d+)$/.exec(url);
      if (height) return blocks[+height[1]] ? { ok: true, text: async () => 'hash' + height[1] } : { ok: false, status: 404 };
      const block = /\/api\/block\/hash(\d+)$/.exec(url);
      if (block) return { ok: true, json: async () => ({ merkle_root: blocks[+block[1]] }) };
      throw new Error('unexpected fetch in test: ' + url);
    });
  });

  afterEach(() => {
    poller.ngOnDestroy();
    g.fetch = previousFetch;
  });

  function start(status: OtsLocalStamp['status'], calendars: OtsLocalCalendar[], age = HOUR): void {
    stored = {
      id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', fileHashHex: HASH, submittedAt: Date.now() - age, calendars,
      status, readyAt: status === 'ready' ? Date.now() - age : null, downloadedAt: null, downloadCount: 0,
    };
    poller = new OtsPollerService({
      snapshot: () => [stored],
      update: (_id: string, fn: (s: OtsLocalStamp) => OtsLocalStamp) => { stored = fn(stored); },
    } as unknown as OtsStoreService);
  }

  /** One poll: every calendar is asked and every check has ended. */
  async function tick(): Promise<void> {
    const p = poller as unknown as { tick(): void; inflight: Set<string> };
    // the constructor's own first tick is timer-driven
    await new Promise((r) => setTimeout(r));
    p.tick();
    while (p.inflight.size > 0) await new Promise((r) => setTimeout(r));
  }

  const waiting = (): OtsLocalCalendar => calendar('alice', pendingBody(0x61), null);

  it('a proof that leads to the Merkle root of its block: stored, with the block, and the stamp is ready', async () => {
    proxy = { alice: publishedBody(7) };
    start('queued', [waiting()]);
    await tick();
    expect(stored.status).toBe('ready');
    expect(stored.readyAt).not.toBeNull();
    expect(stored.calendars[0]).toEqual({
      ...calendar('alice', pendingBody(0x61), publishedBody(7), 7), lastCheckedAt: expect.any(Number),
    });
  });

  it.each<[string, Proxy, string | null, string]>([
    ['a page instead of a proof', HTML, 'the answer could not be read', 'error'],
    ['a proof that is cut off', publishedBody(7).slice(0, -1), 'the answer could not be read', 'error'],
    ['an empty answer', [], 'the answer could not be read', 'error'],
    ['only another pending marker', pendingBody(0x61), 'the answer names no Bitcoin block', 'error'],
    ['a block with another Merkle root', publishedBody(9), 'the answer does not match its Bitcoin block', 'error'],
    ['a block that does not exist yet', publishedBody(100), null, 'pending'],
    ['an HTTP error', 502, 'HTTP 502', 'error'],
  ])('%s: nothing is stored, the stamp stays queued and the calendar is asked again', async (_name, answer, errorMessage, lastResult) => {
    blocks[9] = 'ee'.repeat(32);
    proxy = { alice: answer };
    start('queued', [waiting()]);
    await tick();
    expect(stored.status).toBe('queued');
    expect(stored.readyAt).toBeNull();
    expect(stored.calendars[0]).toMatchObject({ upgradedBase64: null, lastResult, errorMessage });
    expect(stored.calendars[0].provenHeight).toBeUndefined();

    proxy = { alice: publishedBody(7) };
    await tick();
    expect(stored.status).toBe('ready');
    expect(stored.calendars[0].provenHeight).toBe(7);
  });

  it('just ready: the other calendars are still asked, and their proof is added', async () => {
    proxy = { bob: publishedBody(8) };
    start('ready', [calendar('alice', pendingBody(0x61), publishedBody(7), 7), calendar('bob', pendingBody(0x62), null)], 60_000);
    const readyAt = stored.readyAt;
    await tick();
    expect(new Set(asked)).toEqual(new Set(['bob']));
    expect(stored.calendars[1].provenHeight).toBe(8);
    expect(stored.readyAt).toBe(readyAt);
  });

  it('ready for longer than 90 seconds: nobody is asked, and the proven answer is not looked up again', async () => {
    start('ready', [calendar('alice', pendingBody(0x61), publishedBody(7), 7), calendar('bob', pendingBody(0x62), null)], 91_000);
    await tick();
    expect(g.fetch).not.toHaveBeenCalled();
    expect(stored.status).toBe('ready');
  });

  it('a stored answer without a recorded block is compared without asking the calendar, whatever its age', async () => {
    start('ready', [calendar('alice', pendingBody(0x61), publishedBody(7))], 100 * HOUR);
    await tick();
    expect(asked).toEqual([]);
    expect(stored.status).toBe('ready');
    expect(stored.calendars[0].provenHeight).toBe(7);
  });

  it('a stored answer whose block cannot be looked up now: the row stays as it is', async () => {
    blocks = {};
    start('ready', [calendar('alice', pendingBody(0x61), publishedBody(7))]);
    const before = stored;
    await tick();
    expect(stored).toBe(before);
    expect(asked).toEqual([]);
  });

  it.each([['a page', HTML], ['a cut-off proof', CUT_OFF]])('a stored answer that is %s: the calendar is asked again and the stamp waits', async (_name, body) => {
    proxy = { alice: 'pending' };
    start('ready', [calendar('alice', pendingBody(0x61), body)]);
    await tick();
    expect(asked.length).toBeGreaterThan(0);
    expect(stored.status).toBe('queued');
    expect(stored.readyAt).toBeNull();
    expect(stored.calendars[0]).toMatchObject({ lastResult: 'pending', upgradedBase64: calendar('alice', [], body).upgradedBase64 });

    proxy = { alice: publishedBody(7) };
    await tick();
    expect(stored.status).toBe('ready');
    expect(stored.calendars[0]).toMatchObject({ provenHeight: 7, upgradedBase64: calendar('alice', [], publishedBody(7)).upgradedBase64 });
  });

  it('one stored answer refused, the other proven: the stamp stays ready', async () => {
    proxy = { alice: 'pending' };
    start('ready', [calendar('alice', pendingBody(0x61), HTML), calendar('bob', pendingBody(0x62), publishedBody(8))]);
    await tick();
    expect(stored.status).toBe('ready');
    expect(stored.calendars.map((c) => c.lastResult)).toEqual(['pending', 'published']);
  });

  it.each<[string, Proxy]>([
    ['still pending', 'pending'], ['a page instead of a proof', HTML], ['an HTTP error', 502], ['another proof', publishedBody(8)],
  ])('late answer "%s" after another tab stored a proof: the proof stays', async (_name, answer) => {
    proxy = { alice: answer };
    start('queued', [waiting()]);
    const proven: OtsLocalStamp = {
      ...stored, status: 'ready', readyAt: 5, calendars: [calendar('alice', pendingBody(0x61), publishedBody(7), 7)],
    };
    const ask = g.fetch as (url: string) => Promise<unknown>;
    g.fetch = async (url: string) => { stored = proven; return ask(url); };
    await tick();
    expect(asked.length).toBeGreaterThan(0);
    expect(stored).toEqual(proven);
  });

  it('after 48 hours without an answer the stamp is given up, unless another tab just finished it', async () => {
    start('queued', [waiting()], 49 * HOUR);
    const old = stored;
    await tick();
    expect(stored.status).toBe('failed');
    expect(asked).toEqual([]);

    stored = { ...old, status: 'ready', readyAt: 5 };
    const p = poller as unknown as { advanceStamp(s: OtsLocalStamp, now: number): unknown };
    p.advanceStamp(old, Date.now());
    expect(stored.status).toBe('ready');
  });
});
