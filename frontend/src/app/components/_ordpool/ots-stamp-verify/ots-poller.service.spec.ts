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
      read: () => stored,
      update: (_id: string, fn: (s: OtsLocalStamp) => OtsLocalStamp) => { stored = fn(stored); return true; },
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

describe('OtsPollerService asks sparingly', () => {
  const MINUTE = 60_000;
  const START = 1_800_000_000_000;
  let rows: OtsLocalStamp[];
  let poller: OtsPollerService;
  /** Every request with the minute it went out. */
  let asked: [string, number][];
  /** Answers held back until the test lets them go, by calendar. */
  let held: Record<string, () => void>;
  let hold: Set<string>;
  let hidden: boolean;
  const g = globalThis as { fetch?: unknown };
  let previousFetch: unknown;
  const minute = (): number => (Date.now() - START) / MINUTE;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
    previousFetch = g.fetch;
    asked = [];
    held = {};
    hold = new Set();
    hidden = false;
    jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => hidden ? 'hidden' : 'visible');
    g.fetch = jest.fn(async (url: string) => {
      const name = /\/ots\/upgrade\/(\w+)\.example\/cd$/.exec(url)![1];
      asked.push([name, minute()]);
      if (hold.has(name)) await new Promise<void>((r) => { held[name] = r; });
      return { status: 200, headers: { get: () => 'application/json' }, json: async () => ({ status: 'pending' }) };
    });
  });

  afterEach(() => {
    poller.ngOnDestroy();
    g.fetch = previousFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function row(id: string, status: OtsLocalStamp['status'], calendars: OtsLocalCalendar[], over: Partial<OtsLocalStamp> = {}): OtsLocalStamp {
    return {
      id, filename: id, fileHashAlgo: 'sha256', fileHashHex: HASH, submittedAt: START - HOUR, calendars,
      status, readyAt: status === 'ready' ? START : null, downloadedAt: null, downloadCount: 0, ...over,
    };
  }
  const proven = (): OtsLocalCalendar => calendar('alice', pendingBody(0x61), publishedBody(7), 7);
  const open = (name: string): OtsLocalCalendar => ({ ...calendar(name, pendingBody(0x62), null), lastCheckedAt: START - MINUTE });

  function start(...stamps: OtsLocalStamp[]): void {
    rows = stamps;
    poller = new OtsPollerService({
      snapshot: () => rows,
      update: (id: string, fn: (s: OtsLocalStamp) => OtsLocalStamp) => { rows = rows.map((s) => s.id === id ? fn(s) : s); },
    } as unknown as OtsStoreService);
  }
  const pass = (minutes: number): Promise<void> => jest.advanceTimersByTimeAsync(minutes * MINUTE);
  function show(visible: boolean): void {
    hidden = !visible;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('a waiting stamp is asked every minute', async () => {
    start(row('a', 'queued', [open('bob')]));
    await pass(3);
    expect(asked).toEqual([['bob', 0], ['bob', 1], ['bob', 2], ['bob', 3]]);
  });

  it('a ready stamp asks the open calendars every minute for 90 seconds, then every 10 minutes', async () => {
    start(row('a', 'ready', [proven(), open('bob')]));
    await pass(35);
    expect(asked).toEqual([['bob', 0], ['bob', 1], ['bob', 11], ['bob', 21], ['bob', 31]]);
  });

  it('it stops when the stamp is 48 hours old', async () => {
    start(row('a', 'ready', [proven(), open('bob')], { submittedAt: START - 48 * HOUR + 15 * MINUTE, readyAt: START - HOUR }));
    await pass(60);
    expect(asked).toEqual([['bob', 9]]);
  });

  it('it stops when every calendar has a proof', async () => {
    start(row('a', 'ready', [proven()]));
    await pass(60);
    expect(g.fetch).not.toHaveBeenCalled();
  });

  it('a hidden page asks nobody; back in front it asks at once, if the last question is 10 minutes old', async () => {
    start(row('a', 'ready', [proven(), open('bob')], { readyAt: START - HOUR }));
    await pass(9);
    expect(asked).toEqual([['bob', 9]]);
    show(false);
    await pass(5);
    show(true);
    await pass(0);
    expect(asked).toHaveLength(1);
    show(false);
    await pass(30.5);
    expect(asked).toHaveLength(1);
    show(true);
    await pass(0);
    expect(asked).toEqual([['bob', 9], ['bob', 44.5]]);
  });

  it('several stamps take turns, and the calendars of one stamp are asked together', async () => {
    hold = new Set(['bob', 'carol']);
    start(row('a', 'queued', [open('bob'), open('carol')]), row('b', 'queued', [open('dave')]));
    await pass(0);
    expect(asked.map(([name]) => name)).toEqual(['bob', 'carol']);
    held['bob']();
    await pass(0);
    expect(asked).toHaveLength(2);
    held['carol']();
    await pass(0);
    expect(asked.map(([name]) => name)).toEqual(['bob', 'carol', 'dave']);
  });

  it('a request without an answer holds up the next stamp for 30 seconds and is not sent twice', async () => {
    hold = new Set(['bob']);
    start(row('a', 'queued', [open('bob')]), row('b', 'queued', [open('dave')]));
    await pass(0.4);
    expect(asked).toEqual([['bob', 0]]);
    await pass(1);
    expect(asked).toEqual([['bob', 0], ['dave', 0.5], ['dave', 1]]);
  });

  it('back in front while a round still runs: the round is not doubled', async () => {
    hold = new Set(['bob']);
    start(row('a', 'queued', [open('bob')]), row('b', 'queued', [open('dave')]));
    await pass(0);
    show(true);
    await pass(0);
    expect(asked).toEqual([['bob', 0]]);
  });

  it('hidden while a stamp has its turn: the next stamp waits until the page is back', async () => {
    hold = new Set(['bob']);
    start(row('a', 'queued', [open('bob')]), row('b', 'queued', [open('dave')]));
    await pass(0);
    show(false);
    held['bob']();
    await pass(5);
    expect(asked).toEqual([['bob', 0]]);
  });

  it('a stamp cleared while another has its turn is not asked for', async () => {
    hold = new Set(['bob']);
    start(row('a', 'queued', [open('bob')]), row('b', 'queued', [open('dave')]));
    await pass(0);
    rows = rows.filter((s) => s.id === 'a');
    held['bob']();
    await pass(0);
    expect(asked).toEqual([['bob', 0]]);
  });
});

describe('OtsPollerService asks a calendar once more after 48 hours', () => {
  useNodeCrypto();

  const KEY = 'ordpool:ots:pending';
  const g = globalThis as { fetch?: unknown };
  let previousFetch: unknown;
  let asked: number;
  let answer: () => Promise<unknown>;
  let tabs: { store: OtsStoreService; poller: OtsPollerService }[];

  /** A stamp of an earlier visit: called ready, with a stored answer that proves nothing. */
  const old = (over: Partial<OtsLocalStamp> = {}): OtsLocalStamp => ({
    id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', fileHashHex: HASH, submittedAt: Date.now() - 100 * HOUR,
    calendars: [calendar('alice', pendingBody(0x61), HTML)],
    status: 'ready', readyAt: 1, downloadedAt: null, downloadCount: 0, ...over,
  });
  const row = (): OtsLocalStamp => JSON.parse(localStorage.getItem(KEY)!).stamps[0];

  function openTab(): OtsStoreService {
    const store = new OtsStoreService();
    tabs.push({ store, poller: new OtsPollerService(store) });
    return store;
  }
  function closeTabs(): void {
    tabs.forEach(({ store, poller }) => { poller.ngOnDestroy(); store.ngOnDestroy(); });
    tabs = [];
  }
  /** The parser hashes outside the artificial clock, so both have to run. */
  async function pass(ms: number): Promise<void> {
    // Small steps while a question is prepared and answered, large ones for the quiet time after it.
    for (let done = 0, step = 0; done < ms; done += step) {
      step = done < 10_000 ? 500 : 10_000;
      await jest.advanceTimersByTimeAsync(step);
      await new Promise((r) => jest.requireActual<typeof import('timers')>('timers').setImmediate(r));
    }
  }

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    tabs = [];
    asked = 0;
    answer = async () => ({ status: 200, headers: { get: () => 'application/json' }, json: async () => ({ status: 'pending' }) });
    previousFetch = g.fetch;
    g.fetch = async (url: string) => {
      if (url.includes('/ots/upgrade/')) { asked++; return answer(); }
      if (url.includes('/api/block-height/')) return { ok: true, text: async () => 'hash7' };
      return { ok: true, json: async () => ({ merkle_root: ROOT }) };
    };
    localStorage.setItem(KEY, JSON.stringify({ version: 1, stamps: [old()] }));
  });

  afterEach(() => {
    closeTabs();
    g.fetch = previousFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
    localStorage.clear();
  });

  it('the calendar has the proof: the stamp is ready with it', async () => {
    answer = async () => ({ status: 200, headers: { get: () => 'x' }, arrayBuffer: async () => new Uint8Array(publishedBody(7)).buffer });
    openTab();
    await pass(10_000);
    expect(asked).toBe(1);
    expect(row()).toMatchObject({ status: 'ready', calendars: [{ provenHeight: 7 }] });
  });

  it.each<[string, () => Promise<unknown>]>([
    ['pending', async () => ({ status: 200, headers: { get: () => 'application/json' }, json: async () => ({ status: 'pending' }) })],
    ['an HTTP error', async () => ({ status: 502, headers: { get: () => null } })],
    ['no connection', async () => { throw new Error('offline'); }],
  ])('the answer is %s: the stamp is given up and nobody is asked again, after a reload neither', async (_name, reply) => {
    answer = reply;
    openTab();
    await pass(130_000);
    expect(asked).toBe(1);
    expect(row().status).toBe('failed');
    closeTabs();
    openTab();
    await pass(130_000);
    expect(asked).toBe(1);
  });

  it('the page is closed before the answer arrives: the next visit does not ask again', async () => {
    answer = () => new Promise(() => undefined);
    openTab();
    await pass(10_000);
    expect(asked).toBe(1);
    closeTabs();
    openTab();
    await pass(130_000);
    expect(asked).toBe(1);
    expect(row().status).toBe('failed');
  });

  it('two tabs opened together ask once', async () => {
    openTab();
    openTab();
    await pass(130_000);
    expect(asked).toBe(1);
  });

  it('two tabs that marked the row at the same moment: only the one whose mark stayed asks', async () => {
    const first = openTab();
    const second = openTab();
    // each of them still reads the storage as it was before the other one wrote
    const before = old();
    for (const store of [first, second]) {
      const read = store.read.bind(store);
      jest.spyOn(store, 'read').mockImplementationOnce(() => before).mockImplementation(read);
    }
    await pass(10_000);
    expect(asked).toBe(1);
  });

  it('the mark cannot be stored: nobody is asked', async () => {
    const store = openTab();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await pass(130_000);
    expect(asked).toBe(0);
    expect(store.snapshot()[0].status).toBe('failed');
  });
});
