/**
 * @test-kind unit
 * Real:   WalletHistoryService with the SDK's history, transport and decisions; commit and reveal are real transactions, their ids computed from the bytes
 * Faked:  the node (fetch), with our electrs' answers for a known and an unknown transaction (api.ordpool.space, captured 2026-12-22)
 * Proves: a signed pair is in the browser's storage before anything is sent and stays there until its reveal confirms; nothing is sent when it cannot be stored; the next page load sends a missing reveal; an open pair under the earlier key is found, sent and moved once confirmed; what cannot be read stays stored; the one-time key is in the storage with its pair, and in nothing a page shows, offers to copy or logs
 */
import { TestBed } from '@angular/core/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { broadcastCommitAndReveal, Cat21Service, InscribeInputError, inscribeHistoryRecord, InscribeRevealPendingError, KnownOrdinalWalletType, Network, SignedCommitAndReveal, WalletHistoryEntry } from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { CONFIRMED_WATCH_EVERY_MS, NOT_CHECKED_AFTER_MS, RECHECK_AFTER_MS, WATCH_EVERY_MS, WalletHistoryService } from './wallet-history.service';

const NODE = 'http://node.test.invalid';
const KEY = 'ordpool-wallet-history-regtest';
const EARLIER = 'ordpool-signed-reveals-regtest';
const ONE_TIME_KEY = '07'.repeat(32);

/** A real commit and the reveal that spends it; `n` makes the pair unique. */
function pairOf(n: number): SignedCommitAndReveal {
  const raw = (txid: string): { hex: string; txid: string } => {
    const tx = new Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
    tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: BigInt(1_000) });
    tx.addInput({ txid, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: BigInt(2_000) }, finalScriptWitness: [new Uint8Array(64).fill(1)] });
    return { hex: hex.encode(tx.extract()), txid: tx.id };
  };
  const commit = raw(n.toString(16).padStart(64, '0'));
  const reveal = raw(commit.txid);
  return {
    commitHex: commit.hex, commitTxId: commit.txid, revealHex: reveal.hex, revealTxId: reveal.txid,
    commitAddress: 'bcrt1pcommit',
    inscriptionCount: 1, recipients: ['bcrt1precipient'], payer: 'bcrt1qpayer', ordinalsAddress: 'bcrt1pordinals', oneTimeKey: ONE_TIME_KEY, walletType: KnownOrdinalWalletType.leather,
  };
}

type Answer = { status: number; body: string };
const ok = (body: unknown): Answer => ({ status: 200, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** A node that knows where each transaction is and what it does with a package or a single send. */
function stubNode() {
  const node = {
    where: new Map<string, 'mempool' | 'confirmed'>(),
    /** The chain tip the node reports; raise it to push a confirmed block deeper. */
    tip: 900,
    /** Block height of a confirmed txid; absent means deep enough to have settled (six+ confirmations). */
    heights: new Map<string, number>(),
    calls: [] as string[],
    sent: [] as string[],
    /** What storage held at the moment of the first send. */
    storedAtSend: null as string | null,
    check: (hexes: string[]): object[] => hexes.map(() => ({ allowed: true })),
    single: { status: 400, body: 'refused' } as Answer,
    lookup: null as Answer | null,
    /** What `/outspend` answers per coin; an unspent coin otherwise. */
    spenders: new Map<string, Answer>(),
    beforeLookup: (): void => undefined,
    /** Every answer waits for this. */
    held: Promise.resolve(),
  };
  const answer = (path: string, body: string): Answer => {
    const [, txid, status] = /^\/tx\/([0-9a-f]{64})(\/status)?$/.exec(path) ?? [];
    if (txid) {
      node.beforeLookup();
      const at = node.where.get(txid);
      if (status) { return ok({ confirmed: at === 'confirmed' }); }
      return node.lookup ?? (at ? ok({ txid, status: at === 'confirmed' ? { confirmed: true, block_height: node.heights.get(txid) ?? 1 } : { confirmed: false } }) : { status: 404, body: 'Transaction not found' });
    }
    const spent = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(path);
    if (spent) { return node.spenders.get(`${spent[1]}:${spent[2]}`) ?? ok({ spent: false }); }
    node.calls.push(path);
    if (path === '/txs/test') { return ok(node.check(JSON.parse(body))); }
    node.storedAtSend ??= localStorage.getItem(KEY);
    if (path === '/txs/package') { return { status: 500, body: 'no answer' }; }
    if (path === '/blocks/tip/height') { return ok(String(node.tip)); }
    if (path !== '/tx') { throw new Error(`unexpected request in spec: ${path}`); }
    node.sent.push(body);
    return node.single;
  };
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    await node.held;
    const a = answer(url.replace(`${NODE}/api`, ''), String(init?.body));
    return { ok: a.status === 200, status: a.status, text: async () => a.body, json: async () => JSON.parse(a.body) };
  }) as unknown as typeof fetch;
  return node;
}

/** A page load: a fresh service over whatever the browser stored. */
function load(): WalletHistoryService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
  ] });
  return TestBed.inject(WalletHistoryService);
}

const send = (service: WalletHistoryService, pair: SignedCommitAndReveal): Promise<unknown> =>
  broadcastCommitAndReveal(service.transport, pair).then(() => null, (e: unknown) => e);
type StoredPair = Extract<WalletHistoryEntry, { kind: 'inscribe' }>;
const stored = (key = KEY): StoredPair[] => JSON.parse(localStorage.getItem(key) ?? '[]');
const revealsStored = (): string[] => stored().map((r) => r.reveal.txid);
/** A pair as it lies under the earlier key. */
const recordOf = (pair: SignedCommitAndReveal) => inscribeHistoryRecord(
  { commit: { txid: pair.commitTxId, hex: pair.commitHex }, reveal: { txid: pair.revealTxId, hex: pair.revealHex } }, [`${pair.revealTxId}i0`], 1_000);
const PAIR_NOT_SAVED = 'Your browser could not save the second transaction, so nothing was sent. If you inscribed a lot in the last hour, wait until that has six confirmations. In a private window, use a normal one. Then try again. Do not clear the data of this site: it may hold transactions you still need.';
const toSend = ({ commitTxId, revealTxId, revealHex }: SignedCommitAndReveal) => ({ commitTxId, revealTxId, revealHex });

/** The browser refuses the writes `refuses` picks. */
function refuseWrites(refuses: (key: string, value: string) => boolean): void {
  const setItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (refuses(k, v)) { throw new DOMException('full', 'QuotaExceededError'); }
    setItem.call(this, k, v);
  });
}

describe('WalletHistoryService: the signed reveal is kept until it confirms', () => {
  const realFetch = globalThis.fetch;
  let logged: jest.SpyInstance;

  beforeEach(() => {
    localStorage.clear();
    logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    globalThis.fetch = realFetch;
    localStorage.clear();
  });

  it('is stored before anything is sent, with the one-time key, which no page gets to see, and a page that opens later sends it', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    const failure = await send(load(), pair);
    expect(failure).toBeInstanceOf(InscribeRevealPendingError);
    expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { commit: unknown; reveal: unknown }) => [r.commit, r.reveal])).toEqual([[
      { txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex },
    ]]);
    // With it the amount can still be fetched when the inscription becomes impossible.
    expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { oneTimeKey: unknown }) => r.oneTimeKey)).toEqual([ONE_TIME_KEY]);
    expect(stored().map((r) => r.oneTimeKey)).toEqual([ONE_TIME_KEY]);
    const { message, userMessage } = failure as InscribeRevealPendingError & { userMessage?: string };
    expect(`${message} ${userMessage} ${JSON.stringify(failure)}`).not.toContain(ONE_TIME_KEY);

    // The page is gone. The network has the commit, not the reveal.
    node.where.set(pair.commitTxId, 'mempool');
    node.sent.length = 0;
    node.single = ok(pair.revealTxId);
    const next = load();
    expect(await next.sendMissing()).toBe(true);
    expect(node.sent).toEqual([pair.revealHex]);
    expect(next.stranded()).toEqual([]);
    expect(next.entries().map((e) => 'oneTimeKey' in e)).toEqual([false]);
    // In the mempool is not confirmed: the pair stays.
    expect(revealsStored()).toEqual([pair.revealTxId]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('a reveal the node refuses again is handed to the page, and still kept', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'confirmed');
    const next = load();
    expect(await next.sendMissing()).toBe(false);
    expect(next.stranded()).toEqual([toSend(pair)]);
    expect(next.held().has(pair.revealTxId)).toBe(true);
    next.sent(toSend(pair));
    expect(next.stranded()).toEqual([]);
    expect(next.held().has(pair.revealTxId)).toBe(true);
  });

  it('a status that cannot be stored does not hide a refused reveal', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool');
    refuseWrites(() => true);
    const next = load();
    await next.sendMissing();
    expect(next.stranded()).toEqual([toSend(pair)]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['refuses the write', () => refuseWrites(() => true)],
    ['drops the write silently', () => { jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined); }],
  ])('the browser %s: nothing is sent, and the page knows why', async (_how, spoil) => {
    const node = stubNode();
    const service = load();
    spoil();
    const failure = await send(service, pairOf(1));
    expect((failure as InscribeInputError).code).toBe('pair-not-saved');
    expect((failure as InscribeInputError).userMessage).toBe(PAIR_NOT_SAVED);
    expect(node.calls).toEqual(['/txs/test']);
  });

  describe('the commit is already out when the pair is checked', () => {
    const commitOut = (hexes: string[]): object[] => hexes.length === 2
      ? [{ allowed: false, 'reject-reason': 'txn-already-in-mempool' }, { allowed: false, 'reject-reason': 'missing-inputs' }]
      : [{ allowed: true }];

    it('the pair is stored, and the check of the reveal alone leaves it as it is', async () => {
      const node = stubNode();
      node.check = commitOut;
      const pair = pairOf(1);
      node.single = ok(pair.revealTxId);
      expect(await send(load(), pair)).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { reveal: { txid: string } }) => r.reveal.txid)).toEqual([pair.revealTxId]);
      expect(revealsStored()).toEqual([pair.revealTxId]);
    });

    it('it cannot be stored: the reveal is sent all the same', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.single = ok(pairOf(1).revealTxId);
      const service = load();
      refuseWrites(() => true);
      expect(await send(service, pairOf(1))).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
    });
  });

  it('a pair the node refuses is not stored: nothing of it can be out', async () => {
    const node = stubNode();
    node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'min relay fee not met' }));
    await send(load(), pairOf(1));
    expect(node.calls).toEqual(['/txs/test']);
    expect(stored()).toEqual([]);
  });

  it.each([
    ['no answer', { status: 502, body: 'bad gateway' }],
    ['an answer without a status', ok({})],
  ])('a lookup with %s claims nothing: not sent, still pending', async (_what, lookup) => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.lookup = lookup;
    node.sent.length = 0;
    const next = load();
    expect(await next.sendMissing()).toBe(false);
    expect(node.sent).toEqual([]);
    expect(next.stranded()).toEqual([]);
    expect(stored().map((r) => r.status)).toEqual(['pending']);
  });

  it('start looks again until the node has the commit, then sends once and stops', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.sent.length = 0;
    node.single = ok(pair.revealTxId);
    jest.useFakeTimers();
    let lookups = 0;
    node.beforeLookup = () => { lookups++; };
    void load().start();
    await jest.advanceTimersByTimeAsync(RECHECK_AFTER_MS[0] - 1);
    expect(lookups).toBe(2); // the reveal, then its commit
    expect(node.sent).toEqual([]);
    node.where.set(pair.commitTxId, 'mempool');
    await jest.advanceTimersByTimeAsync(1);
    expect(node.sent).toEqual([pair.revealHex]);
    await jest.advanceTimersByTimeAsync(600_000);
    expect(lookups).toBe(4);
  });

  it.each([
    ['text that is no JSON', (raw: string) => raw.slice(0, -5), (raw: string) => raw],
    ['one entry whose bytes are another transaction', (raw: string) => {
      const [r] = JSON.parse(raw);
      return JSON.stringify([{ ...r, reveal: { ...r.reveal, txid: 'f'.repeat(64) } }]);
    }, (raw: string) => JSON.parse(raw)[0]],
  ])('%s stays stored as it is beside the next pair', async (_what, spoil, kept) => {
    stubNode();
    await send(load(), pairOf(1));
    const spoiled = spoil(localStorage.getItem(KEY) as string);
    localStorage.setItem(KEY, spoiled);
    await send(load(), pairOf(2));
    const [entry, unreadable] = stored();
    expect(entry.reveal.txid).toBe(pairOf(2).revealTxId);
    expect(unreadable).toEqual(kept(spoiled));
  });

  it('unreadable text in a browser that stores nothing more: nothing is sent, and the text stays', async () => {
    const node = stubNode();
    localStorage.setItem(KEY, '{broken');
    refuseWrites(() => true);
    const failure = await send(load(), pairOf(1));
    expect((failure as InscribeInputError).code).toBe('pair-not-saved');
    expect(node.calls).toEqual(['/txs/test']);
    expect(node.sent).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe('{broken');
  });

  it('an unreadable record beside an open one, in a full browser: the open reveal is still held and sent', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    const raw = JSON.stringify([...JSON.parse(localStorage.getItem(KEY) as string), { v: 1 }]);
    localStorage.setItem(KEY, raw);
    refuseWrites(() => true);
    node.where.set(pair.commitTxId, 'mempool');
    node.sent.length = 0;
    node.single = ok(pair.revealTxId);
    const next = load();
    await next.sendMissing();
    expect(next.held().has(pair.revealTxId)).toBe(true);
    expect(node.sent).toEqual([pair.revealHex]);
    expect(localStorage.getItem(KEY)).toBe(raw);
  });

  it('a pair stored in another tab during the lookup survives it, and a confirmed one stays confirmed', async () => {
    const node = stubNode();
    const [first, second] = [pairOf(1), pairOf(2)];
    await send(load(), first);
    const other = JSON.parse(localStorage.getItem(KEY) as string);
    localStorage.clear();
    await send(load(), second);
    const [mine] = JSON.parse(localStorage.getItem(KEY) as string);
    node.beforeLookup = () => {
      node.beforeLookup = () => undefined;
      localStorage.setItem(KEY, JSON.stringify([...other, { ...mine, status: 'confirmed' }]));
    };
    await load().sendMissing();
    expect(Object.fromEntries(stored().map((r) => [r.reveal.txid, r.status]))).toEqual({
      [first.revealTxId]: 'pending', [second.revealTxId]: 'confirmed',
    });
  });

  it('an unfinished pair never gives way; when space runs out confirmed ones go, oldest first', async () => {
    const node = stubNode();
    const pairs = Array.from({ length: 13 }, (_, i) => pairOf(i + 1));
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now++);
    const service = load();
    for (const p of pairs.slice(0, 12)) { await send(service, p); }
    expect(revealsStored()).toHaveLength(12);
    // The second and third have confirmed; the browser has room for one more pair only when one of them goes.
    for (const p of pairs.slice(1, 3)) { node.where.set(p.revealTxId, 'confirmed'); }
    await load().sendMissing();
    const pairLength = JSON.stringify(stored().find((r) => r.reveal.hex !== null)).length;
    const room = (localStorage.getItem(KEY) as string).length + pairLength - 20;
    refuseWrites((_key, value) => value.length > room);
    await send(load(), pairs[12]);
    expect(new Set(revealsStored())).toEqual(new Set(pairs.filter((_, i) => i !== 1).map((p) => p.revealTxId)));
  });

  describe('confirmed is not settled until the block is six deep', () => {
    it('on the next load, entries confirmed but not yet six deep keep their signed transactions, and drop them once the blocks arrive', async () => {
      const node = stubNode();
      const pairs = [pairOf(1), pairOf(2)];
      for (const p of pairs) { await send(load(), p); }
      // Both reveals are in a block, but only one block deep: still kept.
      for (const p of pairs) { node.where.set(p.revealTxId, 'confirmed'); node.heights.set(p.revealTxId, node.tip); }
      expect(await load().sendMissing()).toBe(false);
      expect(stored().every((r) => r.reveal.hex !== null)).toBe(true);
      // Six confirmations later: the signed bytes are no longer needed, so space is freed.
      node.tip += 6;
      expect(await load().sendMissing()).toBe(true);
      expect(stored().every((r) => r.reveal.hex === null)).toBe(true);
    });

    it('on an open page, a confirmed entry is looked at again every few minutes, and freed once its block is deep', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.revealTxId, 'confirmed'); node.heights.set(pair.revealTxId, node.tip);
      jest.useFakeTimers();
      const page = load();
      void page.start();
      await jest.advanceTimersByTimeAsync(RECHECK_AFTER_MS.reduce((a, b) => a + b, 0) + 1);
      expect(stored()[0].reveal.hex).not.toBeNull(); // confirmed shallow: still kept
      node.tip += 6;
      await jest.advanceTimersByTimeAsync(CONFIRMED_WATCH_EVERY_MS + WATCH_EVERY_MS);
      expect(stored()[0].reveal.hex).toBeNull(); // the next confirmed-watch round frees it
    });

    it('the block is replaced: on the next load the node no longer has the reveal, and the kept transaction goes out again', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      // Confirmed one block deep, so its signed bytes are still held.
      node.where.set(pair.revealTxId, 'confirmed'); node.heights.set(pair.revealTxId, node.tip);
      await load().sendMissing();
      node.sent.length = 0;
      node.single = ok(pair.revealTxId);
      // The block drops out: the node knows only the payment, not the reveal.
      node.where.delete(pair.revealTxId);
      node.where.set(pair.commitTxId, 'mempool');
      await load().sendMissing();
      expect(node.sent).toEqual([pair.revealHex]);
    });

    it('the block is replaced: an open page notices and re-sends the kept reveal without a reload', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.revealTxId, 'confirmed'); node.heights.set(pair.revealTxId, node.tip);
      node.single = ok(pair.revealTxId);
      jest.useFakeTimers();
      const page = load();
      void page.start();
      await jest.advanceTimersByTimeAsync(RECHECK_AFTER_MS.reduce((a, b) => a + b, 0) + 1);
      node.sent.length = 0;
      node.where.delete(pair.revealTxId);
      node.where.set(pair.commitTxId, 'mempool');
      await jest.advanceTimersByTimeAsync(CONFIRMED_WATCH_EVERY_MS + WATCH_EVERY_MS);
      expect(node.sent).toEqual([pair.revealHex]);
    });
  });

  describe('a pair under the earlier key', () => {
    it('still waiting for its reveal: found on the next page load and sent, and it moves over once confirmed', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      localStorage.setItem(EARLIER, JSON.stringify([recordOf(pair)]));
      node.where.set(pair.commitTxId, 'mempool');
      node.single = ok(pair.revealTxId);
      const page = load();
      expect(await page.sendMissing()).toBe(true);
      expect(node.sent).toEqual([pair.revealHex]);
      expect(page.held().has(pair.revealTxId)).toBe(true);
      expect(stored(EARLIER).map((r) => [r.commit.txid, r.status])).toEqual([[pair.commitTxId, 'pending']]);
      expect(stored()).toEqual([]);

      node.where.set(pair.revealTxId, 'confirmed');
      await load().sendMissing();
      expect(stored(EARLIER)).toEqual([]);
      expect(stored().map((r) => [r.reveal, r.status])).toEqual([[{ txid: pair.revealTxId, hex: null }, 'confirmed']]);
    });

    it('refused by the node: it is offered on the page', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      localStorage.setItem(EARLIER, JSON.stringify([recordOf(pair)]));
      node.where.set(pair.commitTxId, 'confirmed');
      const page = load();
      await page.sendMissing();
      expect(page.stranded()).toEqual([toSend(pair)]);
      expect(stored(EARLIER).map((r) => r.status)).toEqual(['commit-only']);
    });

    it('an entry beside it that cannot be read stays stored', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      const unreadable = { ...recordOf(pairOf(2)), v: 7 };
      localStorage.setItem(EARLIER, JSON.stringify([unreadable, recordOf(pair)]));
      node.where.set(pair.revealTxId, 'confirmed');
      await load().sendMissing();
      expect(JSON.parse(localStorage.getItem(EARLIER) as string)).toEqual([unreadable]);
      expect(revealsStored()).toEqual([pair.revealTxId]);
    });

    it('text set aside by hand under its own key is left alone', async () => {
      stubNode();
      localStorage.setItem(`${EARLIER}-unreadable`, '{broken');
      const page = load();
      await send(page, pairOf(1));
      await page.sendMissing();
      expect(localStorage.getItem(`${EARLIER}-unreadable`)).toBe('{broken');
    });
  });

  describe('closing or reloading the page', () => {
    const asks = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('asks while a reveal is only in this page, and no longer once every one is copied', () => {
      const service = load();
      expect(asks()).toBe(false);
      service.offerToCopy({ txid: 'a'.repeat(64), hex: '01' });
      service.offerToCopy({ txid: 'b'.repeat(64), hex: '02' });
      expect(asks()).toBe(true);
      service.noteCopied('a'.repeat(64));
      expect(service.onlyHere().map((r) => r.hex)).toEqual(['02']);
      expect(asks()).toBe(true);
      service.noteCopied('b'.repeat(64));
      expect(service.onlyHere()).toEqual([]);
      expect(asks()).toBe(false);
    });

    it('asks for a reveal to send again that the browser did not store, until it is sent', () => {
      const service = load();
      service.strand(toSend(pairOf(1)));
      expect(asks()).toBe(true);
      service.sent(toSend(pairOf(1)));
      expect(asks()).toBe(false);
    });

    it('does not ask for a reveal to send again that the browser holds', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, 'mempool');
      const next = load();
      await next.sendMissing();
      expect(next.stranded()).toEqual([toSend(pair)]);
      expect(asks()).toBe(false);
    });
  });

  it('an exported commit seen on the network later, on a page that stays open: its reveal is sent', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    const { commitHex: _signedElsewhere, ...known } = pair;
    localStorage.setItem(KEY, JSON.stringify([{
      v: 2, kind: 'inscribe', createdAt: 1_000, recipients: [], payer: null, status: 'exported', commitInputs: [`${'1'.repeat(64)}:0`],
      commit: { txid: known.commitTxId, hex: null }, reveal: { txid: known.revealTxId, hex: known.revealHex }, inscriptionIds: [`${known.revealTxId}i0`],
    }]));
    node.single = ok(pair.revealTxId);
    jest.useFakeTimers();
    void load().start();
    await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 5);
    expect(node.sent).toEqual([]);
    node.where.set(pair.commitTxId, 'mempool');
    await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
    expect(node.sent).toEqual([pair.revealHex]);
  });

  it('in a hidden tab an export is still watched, in one round with a list, and no longer once its reveal is out', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    localStorage.setItem(KEY, JSON.stringify([{
      v: 2, kind: 'inscribe', createdAt: 1_000, recipients: [], payer: null, status: 'exported', commitInputs: [`${'1'.repeat(64)}:0`],
      commit: { txid: pair.commitTxId, hex: null }, reveal: { txid: pair.revealTxId, hex: pair.revealHex }, inscriptionIds: [`${pair.revealTxId}i0`],
    }]));
    node.single = ok(pair.revealTxId);
    let lookups = 0;
    node.beforeLookup = () => { lookups++; };
    const asked = (): number => { const n = lookups; lookups = 0; return n; };
    const answer = globalThis.fetch;
    // The node hands out the commit that was signed elsewhere.
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => String(url).endsWith(`/tx/${pair.commitTxId}/hex`)
      ? { ok: true, status: 200, text: async () => pair.commitHex } : answer(url, init)) as unknown as typeof fetch;
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    try {
      jest.useFakeTimers();
      const page = load();
      const list = {};
      page.follow(list, true);
      void page.start();
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 5);
      asked();
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(asked()).toBe(2); // the reveal, then its commit: one round for the list and the export
      hidden = true;
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(asked()).toBe(2);
      node.where.set(pair.commitTxId, 'mempool');
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(node.sent).toEqual([pair.revealHex]);
      expect(stored().map((r) => r.status)).toEqual(['pending']);
      asked();
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 5);
      expect(asked()).toBe(0);
      expect(node.sent).toHaveLength(1);
    } finally { delete (document as unknown as Record<string, unknown>)['hidden']; }
  });

  it('one round at a time: whoever asks meanwhile gets its answer, and a resend waits for its end', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool');
    node.single = ok(pair.revealTxId);
    node.sent.length = 0;
    const page = load();
    const order: string[] = [];
    const [a, b] = [page.sendMissing(), page.sendMissing()];
    const again = page.resend(pair.commitTxId).then(() => order.push('resend'));
    void a.then(() => order.push('round'));
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(node.sent).toEqual([pair.revealHex]);
    await again;
    expect(order).toEqual(['round', 'resend']);
    // The next round is a new one.
    let lookups = 0;
    node.beforeLookup = () => { lookups++; };
    await page.sendMissing();
    expect(lookups).toBeGreaterThan(0);
  });

  it('a round that breaks does not block the next one', async () => {
    stubNode();
    const page = load();
    const broken = jest.spyOn(page.stores.storage, 'load').mockImplementationOnce(() => { throw new Error('locked'); });
    await expect(page.sendMissing()).rejects.toThrow('locked');
    broken.mockRestore();
    expect(await page.sendMissing()).toBe(true);
  });

  it.each([
    'sendrawtransaction RPC error: {"code":-27,"message":"Transaction outputs already in utxo set"}',
    'sendrawtransaction RPC error: {"code":-26,"message":"txn-already-in-mempool"}',
  ])('another tab was faster with the reveal (%s): that is no failure, and nothing is offered', async (body) => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool');
    node.single = { status: 400, body };
    const page = load();
    expect(await page.sendMissing()).toBe(true);
    expect(page.stranded()).toEqual([]);
    expect(Object.values(page.findings())).toEqual(['waiting']);
    expect(await page.resend(pair.commitTxId)).toBeNull();
  });

  describe('an attempt that failed', () => {
    const finding = async (page: WalletHistoryService, wanted: string): Promise<void> => {
      for (let i = 0; i < 50 && Object.values(page.findings())[0] !== wanted; i++) { await new Promise((r) => setTimeout(r)); }
      expect(Object.values(page.findings())).toEqual([wanted]);
    };

    it('is not told as sent: not checked as long as the node takes to answer, then what it says', async () => {
      const node = stubNode();
      const page = load();
      await send(page, pairOf(1));
      let answer = (): void => undefined;
      node.held = new Promise<void>((r) => { answer = r; });
      const asked = jest.mocked(globalThis.fetch).mock.calls.length;
      await page.attemptFailed();
      await new Promise((r) => setTimeout(r, 20));
      expect(jest.mocked(globalThis.fetch).mock.calls.length).toBe(asked + 1);
      expect(page.entries()).toHaveLength(1);
      expect(Object.values(page.findings())).toEqual(['unavailable']);
      answer();
      await finding(page, 'missing');
    });

    it('is asked for also when a round that never saw it is on its way', async () => {
      const node = stubNode();
      const page = load();
      await send(page, pairOf(1));
      const one = localStorage.getItem(KEY)!;
      await send(page, pairOf(2));
      const both = localStorage.getItem(KEY)!;
      localStorage.setItem(KEY, one);
      let answer = (): void => undefined;
      node.held = new Promise<void>((r) => { answer = r; });
      const round = page.sendMissing();
      await new Promise((r) => setTimeout(r, 20));
      localStorage.setItem(KEY, both);
      await page.attemptFailed();
      expect(Object.values(page.findings())).toEqual(['unavailable', 'unavailable']);
      answer();
      await round;
      for (let i = 0; i < 50 && Object.values(page.findings()).includes('unavailable'); i++) { await new Promise((r) => setTimeout(r)); }
      expect(Object.values(page.findings())).toEqual(['missing', 'missing']);
    });

    it('a reveal the button offers to send: nothing is looked up or sent, and it waits once it is out', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      const page = load();
      await send(page, pair);
      node.where.set(pair.commitTxId, 'mempool');
      node.sent.length = 0;
      let lookups = 0;
      node.beforeLookup = () => { lookups++; };
      page.strand(toSend(pair));
      await page.attemptFailed();
      await new Promise((r) => setTimeout(r, 20));
      expect([lookups, node.sent, page.findings()]).toEqual([0, [], { [pair.commitTxId]: 'unavailable' }]);
      page.sent(toSend(pair));
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'waiting' });
    });

    it('what the node said before stays', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      const page = load();
      await send(page, pair);
      node.where.set(pair.commitTxId, 'mempool');
      node.where.set(pair.revealTxId, 'mempool');
      await page.sendMissing();
      await page.attemptFailed();
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'waiting' });
    });
  });

  describe('a node that takes its time', () => {
    afterEach(() => { jest.useRealTimers(); });

    /** From here on the node answers only when told to. */
    function holdAnswers(node: ReturnType<typeof stubNode>): () => Promise<void> {
      let release = (): void => undefined;
      node.held = new Promise<void>((done) => { release = done; });
      return async () => { release(); await jest.advanceTimersByTimeAsync(0); };
    }

    it.each<['mempool' | null, string]>([['mempool', 'waiting'], [null, 'missing']])('after a page load: nothing changes for two seconds, then "not checked", then the late answer (%s: %s)', async (at, said) => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      if (at) { node.where.set(pair.commitTxId, at); node.where.set(pair.revealTxId, at); }
      jest.useFakeTimers();
      const answer = holdAnswers(node);
      const page = load();
      void page.start();
      await jest.advanceTimersByTimeAsync(NOT_CHECKED_AFTER_MS - 1);
      expect(page.entries()).toHaveLength(1);
      expect(page.findings()).toEqual({});
      await jest.advanceTimersByTimeAsync(1);
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'unavailable' });
      await answer();
      expect(page.findings()).toEqual({ [pair.commitTxId]: said });
    });

    it('a quick answer never shows "not checked", and a later slow lookup takes nothing back', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, 'mempool');
      node.where.set(pair.revealTxId, 'mempool');
      jest.useFakeTimers();
      const page = load();
      await page.sendMissing();
      await jest.advanceTimersByTimeAsync(NOT_CHECKED_AFTER_MS);
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'waiting' });
      const answer = holdAnswers(node);
      const later = page.sendMissing();
      await jest.advanceTimersByTimeAsync(NOT_CHECKED_AFTER_MS * 2);
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'waiting' });
      await answer();
      await later;
    });

    it('what this page sent itself stays sent', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      const page = load();
      await send(page, pair);
      await page.attemptSucceeded(pair.commitTxId);
      jest.useFakeTimers();
      const answer = holdAnswers(node);
      const round = page.sendMissing();
      await jest.advanceTimersByTimeAsync(NOT_CHECKED_AFTER_MS * 2);
      expect(page.findings()).toEqual({ [pair.commitTxId]: 'waiting' });
      await answer();
      await round;
    });
  });

  describe('a list on the screen', () => {
    let hidden: boolean;
    beforeEach(() => {
      hidden = false;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    });
    afterEach(() => { delete (document as unknown as Record<string, unknown>)['hidden']; });

    async function waitingPair(): Promise<{ page: WalletHistoryService; node: ReturnType<typeof stubNode>; asked: () => number }> {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, 'mempool');
      node.where.set(pair.revealTxId, 'mempool');
      let lookups = 0;
      node.beforeLookup = () => { lookups++; };
      jest.useFakeTimers();
      const page = load();
      void page.start();
      await jest.advanceTimersByTimeAsync(0);
      return { page, node, asked: () => { const n = lookups; lookups = 0; return n; } };
    }

    it('is asked for once a minute while it follows, and rests in a hidden tab until the person comes back', async () => {
      const { page, asked } = await waitingPair();
      asked();
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(asked()).toBe(0);
      const list = {};
      page.follow(list, true);
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 2);
      expect(asked()).toBe(2);
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 3);
      expect(asked()).toBe(0);
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
      expect(asked()).toBe(1);
      page.follow(list, false);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS * 2);
      expect(asked()).toBe(0);
    });

    it('a node that answers 503 is asked once a minute, not faster', async () => {
      const { page, node, asked } = await waitingPair();
      node.lookup = { status: 503, body: 'busy' };
      page.follow({}, true);
      asked();
      for (let i = 0; i < 3; i++) {
        await jest.advanceTimersByTimeAsync(WATCH_EVERY_MS);
        expect(asked()).toBe(1);
      }
      expect(Object.values(page.findings())).toEqual(['unavailable']);
    });
  });
});
