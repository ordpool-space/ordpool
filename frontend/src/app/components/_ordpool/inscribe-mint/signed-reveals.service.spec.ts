/**
 * @test-kind unit
 * Real:   SignedRevealsService with the SDK's history, transport and decisions; commit and reveal are real transactions, their ids computed from the bytes
 * Faked:  the node (fetch), with our electrs' answers for a known and an unknown transaction (api.ordpool.space, captured 2026-12-22)
 * Proves: a signed pair is in the browser's storage before anything is sent and stays there until its reveal confirms; nothing is sent when it cannot be stored; the next page load sends a missing reveal; the one-time key is never written
 */
import { TestBed } from '@angular/core/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { broadcastCommitAndReveal, Cat21Service, InscribeInputError, InscribeRevealPendingError, Network, SignedCommitAndReveal } from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { RECHECK_AFTER_MS, SignedRevealsService } from './signed-reveals.service';

const NODE = 'http://node.test.invalid';
const KEY = 'ordpool-signed-reveals-regtest';
const ASIDE = `${KEY}-unreadable`;
const EPHEMERAL = new Uint8Array(32).fill(7);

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
    commitAddress: 'bcrt1pcommit', ephemeral: { privKey: EPHEMERAL, pubkeyXonly: new Uint8Array(32).fill(8) },
  };
}

type Answer = { status: number; body: string };
const ok = (body: unknown): Answer => ({ status: 200, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** A node that knows where each transaction is and what it does with a package or a single send. */
function stubNode() {
  const node = {
    where: new Map<string, 'mempool' | 'confirmed'>(),
    calls: [] as string[],
    sent: [] as string[],
    /** What storage held at the moment of the first send. */
    storedAtSend: null as string | null,
    check: (hexes: string[]): object[] => hexes.map(() => ({ allowed: true })),
    single: { status: 400, body: 'refused' } as Answer,
    lookup: null as Answer | null,
    beforeLookup: (): void => undefined,
  };
  const answer = (path: string, body: string): Answer => {
    const [, txid, status] = /^\/tx\/([0-9a-f]{64})(\/status)?$/.exec(path) ?? [];
    if (txid) {
      node.beforeLookup();
      const at = node.where.get(txid);
      if (status) { return ok({ confirmed: at === 'confirmed' }); }
      return node.lookup ?? (at ? ok({ txid, status: { confirmed: at === 'confirmed' } }) : { status: 404, body: 'Transaction not found' });
    }
    node.calls.push(path);
    if (path === '/txs/test') { return ok(node.check(JSON.parse(body))); }
    node.storedAtSend ??= localStorage.getItem(KEY);
    if (path === '/txs/package') { return { status: 500, body: 'no answer' }; }
    if (path !== '/tx') { throw new Error(`unexpected request in spec: ${path}`); }
    node.sent.push(body);
    return node.single;
  };
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const a = answer(url.replace(`${NODE}/api`, ''), String(init?.body));
    return { ok: a.status === 200, status: a.status, text: async () => a.body, json: async () => JSON.parse(a.body) };
  }) as unknown as typeof fetch;
  return node;
}

/** A page load: a fresh service over whatever the browser stored. */
function load(): SignedRevealsService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
  ] });
  return TestBed.inject(SignedRevealsService);
}

const send = (service: SignedRevealsService, pair: SignedCommitAndReveal): Promise<unknown> =>
  broadcastCommitAndReveal(service.transport, pair).then(() => null, (e: unknown) => e);
const stored = (): { commit: { txid: string }; reveal: { txid: string; hex: string }; status: string }[] => JSON.parse(localStorage.getItem(KEY) ?? '[]');
const revealsStored = (): string[] => stored().map((r) => r.reveal.txid);
const toSend = ({ commitTxId, revealTxId, revealHex }: SignedCommitAndReveal) => ({ commitTxId, revealTxId, revealHex });

/** The browser refuses the writes `refuses` picks. */
function refuseWrites(refuses: (key: string, value: string) => boolean): void {
  const setItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (refuses(k, v)) { throw new DOMException('full', 'QuotaExceededError'); }
    setItem.call(this, k, v);
  });
}

describe('SignedRevealsService: the signed reveal is kept until it confirms', () => {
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

  it('is stored before anything is sent, without the one-time key, and a page that opens later sends it', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    expect(await send(load(), pair)).toBeInstanceOf(InscribeRevealPendingError);
    expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { commit: unknown; reveal: unknown }) => [r.commit, r.reveal])).toEqual([[
      { txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex },
    ]]);
    expect(localStorage.getItem(KEY)).not.toContain(hex.encode(EPHEMERAL));

    // The page is gone. The network has the commit, not the reveal.
    node.where.set(pair.commitTxId, 'mempool');
    node.sent.length = 0;
    node.single = ok(pair.revealTxId);
    const next = load();
    expect(await next.sendMissing()).toBe(true);
    expect(node.sent).toEqual([pair.revealHex]);
    expect(next.stranded()).toEqual([]);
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
    expect(next.holds(pair.revealTxId)).toBe(true);
    next.sent(toSend(pair));
    expect(next.stranded()).toEqual([]);
    expect(next.holds(pair.revealTxId)).toBe(true);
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
    expect(failure).toBeInstanceOf(InscribeInputError);
    expect(node.calls).toEqual(['/txs/test']);
    expect(service.storingFailed()).toBe(true);
  });

  describe('the commit is already out when the pair is checked', () => {
    const commitOut = (hexes: string[]): object[] => hexes.length === 2
      ? [{ allowed: false, 'reject-reason': 'txn-already-in-mempool' }, { allowed: false, 'reject-reason': 'missing-inputs' }]
      : [{ allowed: true }];

    it('the pair is stored, and the check of the reveal alone leaves it as it is', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.single = ok('ok');
      const pair = pairOf(1);
      expect(await send(load(), pair)).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { reveal: { txid: string } }) => r.reveal.txid)).toEqual([pair.revealTxId]);
      expect(revealsStored()).toEqual([pair.revealTxId]);
    });

    it('it cannot be stored: the reveal is sent all the same', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.single = ok('ok');
      const service = load();
      refuseWrites(() => true);
      expect(await send(service, pairOf(1))).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(service.storingFailed()).toBe(false);
      expect(logged).toHaveBeenCalledTimes(1);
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
    ['text that is no JSON', (raw: string) => raw.slice(0, -5)],
    ['one record whose bytes are another transaction', (raw: string) => {
      const [r] = JSON.parse(raw);
      return JSON.stringify([{ ...r, reveal: { ...r.reveal, txid: 'f'.repeat(64) } }]);
    }],
  ])('%s is set aside before the next pair is stored over it', async (_what, spoil) => {
    stubNode();
    await send(load(), pairOf(1));
    const spoiled = spoil(localStorage.getItem(KEY) as string);
    localStorage.setItem(KEY, spoiled);
    await send(load(), pairOf(2));
    expect(localStorage.getItem(ASIDE)).toBe(spoiled);
    expect(revealsStored()).toEqual([pairOf(2).revealTxId]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('text that cannot be set aside stays, and nothing is sent', async () => {
    const node = stubNode();
    localStorage.setItem(KEY, '{broken');
    refuseWrites((key) => key !== KEY);
    const service = load();
    await send(service, pairOf(1));
    expect(node.calls).toEqual(['/txs/test']);
    expect(service.storingFailed()).toBe(true);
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
    expect(next.holds(pair.revealTxId)).toBe(true);
    await next.sendMissing();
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
    // The second and third have confirmed; the browser has room for no more than it holds now.
    for (const p of pairs.slice(1, 3)) { node.where.set(p.revealTxId, 'confirmed'); }
    await load().sendMissing();
    const room = (localStorage.getItem(KEY) as string).length + 20;
    refuseWrites((_key, value) => value.length > room);
    await send(load(), pairs[12]);
    expect(new Set(revealsStored())).toEqual(new Set(pairs.filter((_, i) => i !== 1).map((p) => p.revealTxId)));
  });
});
