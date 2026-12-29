/**
 * @test-kind unit
 * Real:   OpenSendsService and WalletHistoryService with the SDK's open sends, history and lookups; commit and reveal are real transactions
 * Faked:  the node (fetch), with our electrs' answers for a known and an unknown transaction (api.ordpool.space, captured 2026-12-22); a spec holds one answer back to put the two in a fixed order
 * Proves: the open sends and the history look after the same reveal at the same time, send it once, and neither waits for the other forever
 */
import { TestBed } from '@angular/core/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { Cat21Service, Network, WalletHistoryEntry, UtxoContentScanner } from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { OpenSendsService } from './open-sends.service';

const NODE = 'http://node.test.invalid';
const REFUSED = 'sendrawtransaction RPC error: {"code":-26,"message":"mempool full"}';
type Inscribe = Extract<WalletHistoryEntry, { kind: 'inscribe' }>;

function spending(txid: string): { txid: string; hex: string } {
  const tx = new Transaction({ disableScriptCheck: true });
  tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: BigInt(1_000) });
  tx.addInput({ txid, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: BigInt(2_000) }, finalScriptWitness: [new Uint8Array(64).fill(1)] });
  return { txid: tx.id, hex: hex.encode(tx.extract()) };
}

let pairs = 0;
/** An inscribe as an earlier page left it. Each one is another pair, because the SDK remembers a reveal that is on its way beyond one test. */
function keptInscribe(): Inscribe {
  const n = ++pairs;
  const commit = spending(String(n).padStart(64, '0'));
  const reveal = spending(commit.txid);
  return {
    v: 2, kind: 'inscribe', createdAt: n, recipients: ['bcrt1precipient'], payer: null, commit, reveal,
    inscriptionIds: [`${reveal.txid}i0`], commitInputs: [`${String(n).padStart(64, '0')}:0`], status: 'pending',
  };
}

const toSend = ({ commit, reveal }: Inscribe) => ({ commitTxId: commit.txid, revealTxId: reveal.txid, revealHex: reveal.hex });

/** Whether it comes to an end at all. */
const ends = (work: Promise<unknown>): Promise<string> =>
  Promise.race([work.then(() => 'ended'), new Promise<string>((r) => setTimeout(() => r('still waiting'), 1_000))]);

describe('OpenSendsService beside the wallet history', () => {
  const realFetch = globalThis.fetch;
  let known: Set<string>;
  let accepted: Set<string>;
  /** Every request, a send by its transaction. */
  let asked: string[];
  let held: { what: string; until: Promise<void> }[];
  let history: WalletHistoryService;
  let open: OpenSendsService;

  /** Holds back the answer to the next request for `what`. Returns the function that lets it go. */
  function hold(what: string): () => void {
    let release = (): void => undefined;
    held.push({ what, until: new Promise<void>((r) => { release = r; }) });
    return release;
  }
  const count = (what: string): number => asked.filter((a) => a === what).length;
  async function until(isSo: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !isSo(); i++) { await new Promise((r) => setTimeout(r, 2)); }
    expect(isSo()).toBe(true);
  }

  function openPage(...kept: Inscribe[]): void {
    localStorage.setItem('ordpool-wallet-history-regtest', JSON.stringify(kept));
    kept.forEach((k) => known.add(k.commit.txid));
    TestBed.configureTestingModule({ providers: [{ provide: bitcoinNetwork, useValue: Network.Regtest }, { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } }, { provide: UtxoContentScanner, useValue: {} }] });
    history = TestBed.inject(WalletHistoryService);
    open = TestBed.inject(OpenSendsService);
  }
  const adopt = (): Promise<void> => open.start();

  beforeEach(() => {
    localStorage.clear();
    [known, accepted, asked, held] = [new Set(), new Set(), [], []];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const what = init?.method === 'POST' ? String(init.body) : url.replace(`${NODE}/api/tx/`, '');
      asked.push(what);
      const i = held.findIndex((h) => h.what === what);
      if (i >= 0) { await held.splice(i, 1)[0].until; }
      const [status, body] = init?.method === 'POST' ? (accepted.has(what) ? [200, spendingIdOf(what)] : [400, REFUSED])
        : known.has(what) ? [200, JSON.stringify({ txid: what, status: { confirmed: false } })] : [404, 'Transaction not found'];
      return { ok: status === 200, status, text: async () => body };
    }) as unknown as typeof fetch;
  });
  afterEach(() => { TestBed.resetTestingModule(); globalThis.fetch = realFetch; localStorage.clear(); });

  const spendingIdOf = (raw: string): string => Transaction.fromRaw(hex.decode(raw), { disableScriptCheck: true }).id;

  it('the open sends are sending, a round of the history begins, the node refuses: both end, and the reveal is offered', async () => {
    const pair = keptInscribe();
    openPage(pair);
    const refuse = hold(pair.reveal.hex);
    const adopted = adopt();
    await until(() => count(pair.reveal.hex) === 1);
    const round = history.sendMissing();
    await until(() => count(pair.commit.txid) === 2);
    refuse();
    expect(await Promise.all([ends(adopted), ends(round)])).toEqual(['ended', 'ended']);
    expect(count(pair.reveal.hex)).toBe(1);
    expect(history.stranded()).toEqual([toSend(pair)]);

    // "Send again" gets this very reveal out.
    accepted.add(pair.reveal.hex);
    expect(await ends(history.resend(pair.commit.txid))).toBe('ended');
    expect(count(pair.reveal.hex)).toBe(2);
    expect(history.stranded()).toEqual([]);
  });

  it('the history is sending, the open sends find the same reveal missing, the node refuses: sent once, both end', async () => {
    const pair = keptInscribe();
    openPage(pair);
    const answerOpenSends = hold(pair.commit.txid);
    const adopted = adopt();
    await until(() => count(pair.commit.txid) === 1);
    const refuse = hold(pair.reveal.hex);
    const round = history.sendMissing();
    await until(() => count(pair.reveal.hex) === 1);
    answerOpenSends();
    await new Promise((r) => setTimeout(r, 20));
    refuse();
    expect(await Promise.all([ends(adopted), ends(round)])).toEqual(['ended', 'ended']);
    expect(count(pair.reveal.hex)).toBe(1);
    expect(history.stranded()).toEqual([toSend(pair)]);
  });

  it('two pairs at once, one refused and one taken: both end, only the refused one is offered', async () => {
    const [refused, taken] = [keptInscribe(), keptInscribe()];
    openPage(refused, taken);
    accepted.add(taken.reveal.hex);
    const [refuse, take] = [hold(refused.reveal.hex), hold(taken.reveal.hex)];
    const adopted = adopt();
    await until(() => count(refused.reveal.hex) === 1 && count(taken.reveal.hex) === 1);
    const round = history.sendMissing();
    // The round takes one after the other, the newest first, and meets each while it is being sent.
    await until(() => count(taken.commit.txid) === 2);
    take();
    await until(() => count(refused.commit.txid) === 2);
    refuse();
    expect(await Promise.all([ends(adopted), ends(round)])).toEqual(['ended', 'ended']);
    expect([count(refused.reveal.hex), count(taken.reveal.hex)]).toEqual([1, 1]);
    expect(history.stranded()).toEqual([toSend(refused)]);
  });

  it('a reveal the history offers already: the open sends leave it alone, and a round that begins then ends too', async () => {
    const pair = keptInscribe();
    openPage(pair);
    await history.sendMissing();
    expect(history.stranded()).toEqual([toSend(pair)]);
    const answerOpenSends = hold(pair.commit.txid);
    const adopted = adopt();
    await until(() => count(pair.commit.txid) === 2);
    const answerRound = hold(pair.commit.txid);
    const round = history.sendMissing();
    await until(() => count(pair.commit.txid) === 3);
    const answerLast = hold(pair.reveal.txid);
    answerOpenSends();
    await new Promise((r) => setTimeout(r, 20));
    answerRound();
    await new Promise((r) => setTimeout(r, 20));
    answerLast();
    expect(await Promise.all([ends(adopted), ends(round)])).toEqual(['ended', 'ended']);
    expect(history.stranded()).toEqual([toSend(pair)]);
  });

  it('while a round of the history is on its way the open sends ask nothing', async () => {
    const pair = keptInscribe();
    openPage(pair);
    accepted.add(pair.reveal.hex);
    const take = hold(pair.reveal.hex);
    const round = history.sendMissing();
    await until(() => count(pair.reveal.hex) === 1);
    const before = asked.length;
    const adopted = adopt();
    await new Promise((r) => setTimeout(r, 20));
    expect(asked.length).toBe(before);
    known.add(pair.reveal.txid);
    take();
    expect(await Promise.all([ends(round), ends(adopted)])).toEqual(['ended', 'ended']);
    expect(count(pair.reveal.hex)).toBe(1);
  });
});
