/**
 * @test-kind unit
 * Real:   the list with WalletHistoryService, the SDK's history, sentences and formats, the parser's pictures; the kept transactions are real bytes
 * Faked:  the node (fetch), electrs and ord (HttpClient), the clipboard
 * Proves: whose entries are shown, which ones as a card with the SDK's sentence and button; "Send again" sends the kept bytes, nothing is sent without a click; "Discard" asks first and keeps on Escape; the full txid is at every shortened one, a link only where the network has it; a name never blocks saving; file names stay in the browser and are plain text
 * Not:    the look, and the order in which a wallet writes an entry
 */
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Pipe, PipeTransform } from '@angular/core';
import { CommonModule } from '@angular/common';
import { provideRouter, RouterModule } from '@angular/router';
import { hex, utf8 } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { Cat21Service, CatMintHistoryEntry, DISCARD_EXPORT_CONFIRMATION, historySentence, InscribeHistoryEntry, KEEP_FIRST_FEE, Network, readWalletHistory, WalletHistoryEntry, WalletHistoryStorage, WalletInfo, OpenSend, OpenSends, UtxoContentScanner } from 'ordpool-sdk';
import { ElectrsApiService } from '../../../services/electrs-api.service';
import { OrdApiService } from '../../../services/ordinals/ord-api.service';
import { bitcoinNetwork, cat21Config } from '../../../services/ordinals/sdk-tokens';
import { EMPTY, NEVER, of, Subject, throwError } from 'rxjs';
import { OpenSendsService } from '../open-sends/open-sends.service';
import { FileNames, shownFileName } from './file-names';
import { CLOCK_EVERY_MS, LOOKUPS_AT_ONCE, WalletHistoryListComponent } from './wallet-history-list.component';
import { WATCH_EVERY_MS, WalletHistoryService } from './wallet-history.service';

const NODE = 'http://node.test.invalid';
const KEY = 'ordpool-wallet-history-regtest';
const NAMES = 'ordpool-file-names-regtest';
const MINE = { paymentAddress: 'bcrt1qmine', ordinalsAddress: 'bcrt1pmine' } as WalletInfo;
const OTHER = { paymentAddress: 'bcrt1qother', ordinalsAddress: 'bcrt1pother' } as WalletInfo;

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStub implements PipeTransform { transform(v: string): string { return v; } }

const push = (b: Uint8Array): string => (b.length < 76 ? b.length.toString(16).padStart(2, '0') : `4c${b.length.toString(16).padStart(2, '0')}`) + hex.encode(b);
const envelope = (type: string, body: string): Uint8Array => hex.decode(`20${'33'.repeat(32)}ac0063036f72640101${push(utf8.decode(type))}00${push(utf8.decode(body))}68`);

/** A real transaction; `n` makes it unique. */
function txOf(input: string, script?: Uint8Array): { txid: string; hex: string } {
  const tx = new Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true, lockTime: 21 });
  tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: BigInt(1_000) });
  const sig = new Uint8Array(64).fill(1);
  tx.addInput({ txid: input, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: BigInt(2_000) },
    finalScriptWitness: script ? [sig, script, new Uint8Array(33).fill(0xc0)] : [sig] });
  return { txid: tx.id, hex: hex.encode(tx.extract()) };
}
const coin = (n: number): string => n.toString(16).padStart(64, '0');
const base = { v: 2 as const, createdAt: Date.now() - 60_000, recipients: ['bcrt1pmine'], payer: 'bcrt1qmine' };
const catEntry = (n: number, over: Partial<CatMintHistoryEntry> = {}): CatMintHistoryEntry => ({ ...base, kind: 'cat-mint', tx: txOf(coin(n)), status: 'pending', ...over });
function inscribeEntry(n: number, over: Partial<InscribeHistoryEntry> = {}, type = 'text/plain;charset=utf-8', body = 'Hello Bitcoin.'): InscribeHistoryEntry {
  const commit = txOf(coin(n)); const reveal = txOf(commit.txid, envelope(type, body));
  return { ...base, kind: 'inscribe', commit, reveal, inscriptionIds: [`${reveal.txid}i0`], commitInputs: [`${coin(n)}:0`], status: 'pending', ...over };
}

describe('WalletHistoryListComponent', () => {
  let where: Map<string, 'mempool' | 'confirmed'>;
  let spentBy: { txid: string; height: number | null } | null;
  let sent: string[];
  let refuse: boolean;
  let lookupDown: boolean;
  let http: HttpTestingController;
  let copied: string[];
  const electrs = { getTransaction$: jest.fn() };
  const ord = { getInscriptionNumber: jest.fn(), getIndexedHeight: jest.fn() };
  const CAT21_ORD = 'http://cat.test.invalid';
  /** What cat21-ord answers for a cat. */
  let catNumber: number | null;
  let catsAsked: string[];
  /** How far cat21-ord has read, null when it does not answer. */
  let catHeight: number | null;
  let heightsAsked: number;

  beforeEach(() => {
    localStorage.clear();
    where = new Map(); spentBy = null; refuse = false; sent = []; copied = []; lookupDown = false; catNumber = null; catsAsked = []; catHeight = 900_000; heightsAsked = 0;
    electrs.getTransaction$.mockReset().mockReturnValue(NEVER);
    ord.getInscriptionNumber.mockReset().mockReturnValue(of(null));
    ord.getIndexedHeight.mockReset().mockReturnValue(of(900_000));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t: string) => { copied.push(t); return Promise.resolve(); } } });
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(`${NODE}/api`, '');
      const answer = (code: number, body: unknown): object => {
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        return { ok: code === 200, status: code, text: async () => text, json: async () => JSON.parse(text) };
      };
      // As ord.cat21.space (--disable-html): anything but exactly this header is refused.
      if (path.startsWith(CAT21_ORD) && new Map(Object.entries(init?.headers ?? {})).get('Accept') !== 'application/json') { return answer(406, 'HTML disabled'); }
      if (path === `${CAT21_ORD}/blockheight`) { heightsAsked++; return catHeight === null ? answer(503, 'busy') : answer(200, catHeight); }
      if (path.startsWith(`${CAT21_ORD}/inscription/`)) {
        const id = path.split('/').pop()!; catsAsked.push(id);
        return catNumber === null ? answer(404, 'null') : answer(200, { id, number: catNumber });
      }
      const [, txid, status] = /^\/tx\/([0-9a-f]{64})(\/status)?$/.exec(path) ?? [];
      if (txid) {
        if (lookupDown) { return answer(503, 'busy'); }
        const at = where.get(txid);
        // A confirmed transaction reports its block height (here deep below the tip of 100), so the SDK sees it is six confirmations down and settles the entry.
        return status ? answer(200, { confirmed: at === 'confirmed' })
          : at ? answer(200, { txid, status: at === 'confirmed' ? { confirmed: true, block_height: 90 } : { confirmed: false } })
            : answer(404, 'Transaction not found');
      }
      if (/\/outspend\//.test(path)) { return lookupDown ? answer(503, 'busy')
        : answer(200, spentBy ? { spent: true, txid: spentBy.txid, vin: 0, status: spentBy.height === null ? { confirmed: false } : { confirmed: true, block_height: spentBy.height } } : { spent: false }); }
      if (path === '/txs/test') { return answer(200, (JSON.parse(String(init?.body)) as string[]).map(() => ({ allowed: true }))); }
      if (path === '/blocks/tip/height') { return answer(200, '100'); }
      if (path === '/tx' && refuse) { return answer(400, 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}'); }
      if (path === '/tx') {
        const raw = String(init?.body); const id = Transaction.fromRaw(hex.decode(raw), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }).id;
        sent.push(raw); where.set(id, 'mempool'); return answer(200, id);
      }
      return answer(404, `no answer for ${path}`);
    }) as unknown as typeof fetch;
    TestBed.configureTestingModule({
      declarations: [WalletHistoryListComponent, RelativeUrlStub],
      imports: [CommonModule, RouterModule],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: bitcoinNetwork, useValue: 'regtest' }, { provide: cat21Config, useValue: { cat21OrdApiUrl: CAT21_ORD } },
        { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } }, { provide: UtxoContentScanner, useValue: {} },
        { provide: ElectrsApiService, useValue: electrs }, { provide: OrdApiService, useValue: ord },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  const store = (...entries: WalletHistoryEntry[]): void => localStorage.setItem(KEY, JSON.stringify(entries));
  const settle = async (f: ComponentFixture<unknown>): Promise<void> => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 5)); f.detectChanges(); } };
  async function show(kind: WalletHistoryEntry['kind'], wallet: WalletInfo | null, ask = true): Promise<ComponentFixture<WalletHistoryListComponent>> {
    const f = TestBed.createComponent(WalletHistoryListComponent);
    f.componentRef.setInput('kind', kind); f.componentRef.setInput('wallet', wallet); f.detectChanges();
    if (ask) { await TestBed.inject(WalletHistoryService).sendMissing(); }
    await settle(f);
    return f;
  }
  const all = (f: ComponentFixture<unknown>, id: string): HTMLElement[] => [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
  const texts = (f: ComponentFixture<unknown>, id: string): string[] => all(f, id).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
  const findings = (f: ComponentFixture<unknown>, id: string): (string | null)[] => all(f, id).map((e) => e.getAttribute('data-finding'));

  it('is not there without an entry', async () => {
    expect((await show('cat-mint', MINE)).nativeElement.textContent.trim()).toBe('');
  });

  it('a waiting mint is a tile with the sleeping cat, only for the wallet it belongs to', async () => {
    const e = catEntry(1); store(e); where.set(e.tx.txid, 'mempool');
    const f = await show('cat-mint', MINE);
    expect(findings(f, 'history-tile')).toEqual(['waiting']);
    expect(texts(f, 'history-state')).toEqual(['Waiting for a block']);
    expect(all(f, 'history-image')[0].getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(all(f, 'history-image')[0].getAttribute('alt')).toBe('Sleeping cat, the mint is not confirmed yet');
    expect(texts(f, 'history-asleep')).toEqual(['Your cat is asleep until its transaction is in a block. Then you see what it looks like.']);
    expect(all(f, 'history-txid')[0].getAttribute('href')).toBe(`/tx/${e.tx.txid}`);
    f.componentRef.setInput('wallet', OTHER); f.detectChanges();
    expect(all(f, 'history-tile')).toHaveLength(0);
    f.componentRef.setInput('wallet', null); f.detectChanges();
    expect(all(f, 'history-tile')).toHaveLength(0);
  });

  it('each page lists its own kind', async () => {
    const [c, i] = [catEntry(1), inscribeEntry(2)]; store(c, i);
    where.set(c.tx.txid, 'mempool'); where.set(i.commit.txid, 'mempool'); where.set(i.reveal.txid, 'mempool');
    expect(all(await show('cat-mint', MINE), 'history-tile').map((e) => e.dataset['txid'])).toEqual([c.tx.txid]);
    expect(all(await show('inscribe', MINE), 'history-tile').map((e) => e.dataset['txid'])).toEqual([i.commit.txid]);
  });

  it('a mint the node does not know is a card whoever is connected; the click sends the same bytes, nothing before it', async () => {
    const e = catEntry(1); store(e);
    const f = await show('cat-mint', null);
    expect(findings(f, 'history-card')).toEqual(['missing']);
    const told = historySentence(e, 'missing');
    expect(texts(f, 'history-sentence')).toEqual([told.sentence]);
    expect(texts(f, 'history-action')).toEqual(['Send again']);
    expect(texts(f, 'history-state')).toEqual(['Not found']);
    expect(all(f, 'history-image')).toHaveLength(0);
    expect(texts(f, 'history-card')[0]).toContain('No preview');
    expect(sent).toEqual([]);
    all(f, 'history-action')[0].click(); await settle(f);
    expect(sent).toEqual([e.tx.hex]);
    expect(all(f, 'history-card')).toHaveLength(0);
    f.componentRef.setInput('wallet', MINE); f.detectChanges();
    expect(findings(f, 'history-tile')).toEqual(['waiting']);
  });

  describe('an inscribe whose second transaction may be missing is never nowhere', () => {
    const strand = async (...open: InscribeHistoryEntry[]): Promise<WalletHistoryService> => {
      const history = TestBed.inject(WalletHistoryService);
      open.forEach((e) => history.strand({ commitTxId: e.commit.txid, revealTxId: e.reveal.txid, revealHex: e.reveal.hex! }));
      await history.attemptFailed();
      return history;
    };
    const cards = (f: ComponentFixture<unknown>): (string | undefined)[] => all(f, 'history-card').map((e) => e.dataset['txid']);

    it.each([['no wallet', null], ['its wallet', MINE], ['another wallet', OTHER]])('after a reload, %s, the node answers 503: "Not checked", with its ids to copy', async (_, wallet) => {
      const e = inscribeEntry(1); store(e); lookupDown = true;
      const f = await show('inscribe', wallet);
      expect(findings(f, 'history-card')).toEqual(['unavailable']);
      expect(texts(f, 'history-state')).toEqual(['Not checked']);
      expect(sent).toEqual([]);
      all(f, 'history-copy').forEach((b) => b.click());
      expect(copied).toEqual([e.commit.txid, e.reveal.txid]);
    });

    it('the box on the page speaks for its own entry only, and only until it is gone or the node has answered', async () => {
      const [a, b] = [inscribeEntry(1), inscribeEntry(2)]; store(a, b); lookupDown = true;
      const history = await strand(a, b);
      const f = await show('inscribe', MINE, false);
      f.componentRef.setInput('boxed', b.commit.txid); f.detectChanges();
      expect(cards(f)).toEqual([a.commit.txid]);
      f.componentRef.setInput('boxed', null); f.detectChanges();
      expect(cards(f).sort()).toEqual([a.commit.txid, b.commit.txid].sort());
      f.componentRef.setInput('boxed', b.commit.txid);
      lookupDown = false; refuse = true; where.set(b.commit.txid, 'mempool');
      await history.sendMissing(); await settle(f);
      expect(all(f, 'history-card').find((e) => e.dataset['txid'] === b.commit.txid)?.dataset['finding']).toBe('commit-only');
    });
  });

  it('a card speaks for its transaction, with the advice about the fee, as long as the list is on the screen', async () => {
    const e = inscribeEntry(1); store(e); lookupDown = true;
    const open = TestBed.inject(OpenSendsService);
    open.sends.add({ action: 'inscribe', state: 'unclear', sentence: 'It may have been sent.', network: Network.Regtest, sendingAddress: 'bcrt1qmine', coins: [], txid: e.commit.txid, isTxidFixed: true, second: e.reveal.hex === null ? null : { txid: e.reveal.txid, hex: e.reveal.hex }, isStored: true });
    expect(open.shown()).toHaveLength(1);
    const f = await show('inscribe', MINE);
    expect(texts(f, 'history-fee-warning')).toEqual([KEEP_FIRST_FEE]);
    expect(open.shown()).toEqual([]);
    f.destroy();
    expect(open.shown()).toHaveLength(1);
  });

  it('an amount to get back is told where its button is, not a second time on a card, also once it is on its way', async () => {
    const [waits, back] = [inscribeEntry(1, { status: 'commit-missing', amountWaits: true }), txOf(coin(9))];
    store(waits);
    const f = await show('inscribe', null, false);
    const open = TestBed.inject(OpenSendsService);
    const told = (over: Partial<OpenSend>): OpenSend => ({ id: 'a', txid: waits.commit.txid, amountBack: 'offered', replacedTxids: [], second: null, ...over }) as unknown as OpenSend;
    let tell: Parameters<OpenSends['subscribe']>[0] = () => undefined;
    jest.spyOn(OpenSends.prototype, 'subscribe').mockImplementationOnce((listener) => { tell = listener; return () => undefined; });
    const own = TestBed.runInInjectionContext(() => new OpenSendsService());
    const again = jest.spyOn(TestBed.inject(WalletHistoryService), 'lookAgain').mockImplementation(() => undefined);
    // Closed there, the card is the one place left.
    expect(all(f, 'history-card')).toHaveLength(1);
    expect(all(f, 'history-action')).toHaveLength(0);
    tell([told({})]);
    expect([...own.tellsAmountOf()]).toEqual([waits.commit.txid]);
    expect(again).toHaveBeenCalledTimes(1);
    tell([told({})]);
    expect(again).toHaveBeenCalledTimes(1);
    // The way back has another id than the entry, whose browser storage may have been too full to name it.
    tell([told({ txid: back.txid, amountBack: 'sent' })]);
    expect([...own.tellsAmountOf()].sort()).toEqual([back.txid, waits.commit.txid].sort());
    expect(again).toHaveBeenCalledTimes(2);
    tell([]);
    expect([...own.tellsAmountOf()]).toEqual([]);

    open.list.set([told({})]);
    f.detectChanges();
    expect(all(f, 'history-card')).toHaveLength(0);
    // After a reload only the stored entry connects the two.
    store({ ...waits, amountWaits: undefined, amountBack: back });
    await TestBed.inject(WalletHistoryService).reload();
    open.list.set([]);
    f.detectChanges();
    expect(all(f, 'history-card')).toHaveLength(1);
    open.list.set([told({ txid: back.txid, amountBack: 'sent' })]);
    f.detectChanges();
    expect(all(f, 'history-card')).toHaveLength(0);
  });

  it('a card of a transaction this page did not send gives no advice about its fee', async () => {
    store(inscribeEntry(1)); lookupDown = true;
    const f = await show('inscribe', MINE);
    expect(all(f, 'history-card')).toHaveLength(1);
    expect(all(f, 'history-fee-warning')).toHaveLength(0);
  });

  it('before the node answered, a card has no button', async () => {
    store(catEntry(1, { status: 'missing' }));
    const f = await show('cat-mint', MINE, false);
    expect(findings(f, 'history-card')).toEqual(['missing']);
    expect(all(f, 'history-action')).toHaveLength(0);
  });

  it('a node that does not answer is "Not checked", never "Not found"', async () => {
    store(catEntry(1)); lookupDown = true;
    const f = await show('cat-mint', MINE);
    expect(findings(f, 'history-card')).toEqual(['unavailable']);
    expect(texts(f, 'history-state')).toEqual(['Not checked']);
    expect(all(f, 'history-image')).toHaveLength(1);
    expect(all(f, 'history-action')).toHaveLength(0);
  });

  it.each(['exported', 'commit-missing', 'commit-only', 'pending'] as const)(
    'without its wallet and without an answer an inscribe stored as %s stays in the list: this browser holds its second transaction', async (status) => {
      const e = inscribeEntry(1, { status }); store(status === 'exported' ? { ...e, commit: { txid: e.commit.txid, hex: null } } : e); lookupDown = true;
      for (const wallet of [null, OTHER]) {
        const f = await show('inscribe', wallet);
        expect(texts(f, 'history-state')).toEqual(['Not checked']);
      }
    });

  it.each([['missing', 1], ['pending', 0]] as const)(
    'without its wallet and without an answer the stored status decides about a mint: %s is listed %i times', async (status, times) => {
      store(catEntry(1, { status })); lookupDown = true;
      for (const wallet of [null, OTHER]) {
        const f = await show('cat-mint', wallet);
        expect(texts(f, 'history-state')).toEqual(Array(times).fill('Not checked'));
      }
    });

  it('an entry that does not say who paid is shown without a wallet', async () => {
    const e = catEntry(1, { payer: null }); store(e); where.set(e.tx.txid, 'mempool');
    expect(findings(await show('cat-mint', null), 'history-tile')).toEqual(['waiting']);
  });

  it('a mint the network refused is not listed', async () => {
    store(catEntry(1, { status: 'not-sent' }));
    expect(all(await show('cat-mint', MINE), 'history-card')).toHaveLength(0);
  });

  it('the first transaction alone: it waits, its id leads to the explorer, that of the second is text', async () => {
    const e = inscribeEntry(1); store(e); where.set(e.commit.txid, 'mempool'); refuse = true;
    const f = await show('inscribe', MINE);
    expect(findings(f, 'history-card')).toEqual(['commit-only']);
    expect(texts(f, 'history-state')).toEqual(['Waiting for a block']);
    expect(all(f, 'history-txid').map((a) => a.getAttribute('href'))).toEqual([`/tx/${e.commit.txid}`, null]);
    expect(all(f, 'history-txid').map((a) => a.title)).toEqual([e.commit.txid, e.reveal.txid]);
  });

  it.each([['confirmed', 'Cannot be confirmed'], ['mempool', 'Coin used twice']])('a coin spent by another transaction (%s) is told as "%s", without a cat', async (at, word) => {
    store(catEntry(1)); spentBy = { txid: coin(777), height: at === 'confirmed' ? 90 : null };
    const f = await show('cat-mint', MINE);
    expect(texts(f, 'history-state')).toEqual([word]);
    expect(all(f, 'history-image')).toHaveLength(0);
  });

  it('"Discard" asks first: "Keep it" has the focus, Escape keeps the entry, only "Yes" removes it', async () => {
    const e = inscribeEntry(1, { status: 'exported' }); store({ ...e, commit: { txid: e.commit.txid, hex: null } });
    const f = await show('inscribe', null);
    document.body.append(f.nativeElement);
    expect(findings(f, 'history-card')).toEqual(['exported']);
    all(f, 'history-action')[0].click(); f.detectChanges(); await settle(f);
    expect(texts(f, 'history-discard-confirmation')).toEqual([DISCARD_EXPORT_CONFIRMATION]);
    expect(document.activeElement).toBe(all(f, 'history-keep')[0]);
    all(f, 'history-keep')[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); f.detectChanges();
    expect(all(f, 'history-discard-confirmation')).toHaveLength(0);
    expect(readWalletHistory(JSON.parse(localStorage.getItem(KEY)!))).toHaveLength(1);
    all(f, 'history-action')[0].click(); f.detectChanges();
    all(f, 'history-discard-yes')[0].click(); await settle(f);
    expect(readWalletHistory(JSON.parse(localStorage.getItem(KEY)!))).toHaveLength(0);
    expect(all(f, 'history-card')).toHaveLength(0);
  });

  it('an exported inscribe that can never be sent is gone from the storage, and the list says so for the rest of the visit', async () => {
    const e = inscribeEntry(1, { status: 'exported' }); const entry = { ...e, commit: { txid: e.commit.txid, hex: null } };
    localStorage.setItem(NAMES, JSON.stringify({ [e.commit.txid]: 'note.txt' }));
    store(entry); spentBy = { txid: coin(777), height: 90 };
    const f = await show('inscribe', null);
    expect(readWalletHistory(JSON.parse(localStorage.getItem(KEY)!))).toHaveLength(0);
    await TestBed.inject(WalletHistoryService).sendMissing(); await settle(f);
    expect(findings(f, 'history-card')).toEqual(['exported-obsolete']);
    expect(texts(f, 'history-title')).toEqual(['note.txt']);
    expect(texts(f, 'history-card')[0]).toMatch(/exported (today|\d{4}-)/);
    expect(texts(f, 'history-sentence')).toEqual([historySentence(entry, 'exported-obsolete').sentence]);
    expect(all(f, 'history-action')).toHaveLength(0);
  });

  it('an export that cannot be checked is not called sent', async () => {
    const e = inscribeEntry(1, { status: 'exported' }); store({ ...e, commit: { txid: e.commit.txid, hex: null } }); lookupDown = true;
    const f = await show('inscribe', MINE);
    expect(findings(f, 'history-card')).toEqual(['unavailable']);
    expect(texts(f, 'history-card')[0]).toMatch(/exported (today|\d{4}-)/);
  });

  it('a card names both transactions; the network has neither, so they are text with the full id, copied whole', async () => {
    const e = inscribeEntry(1); store(e);
    const f = await show('inscribe', MINE);
    const ids = all(f, 'history-txid');
    expect(ids.map((a) => a.title)).toEqual([e.commit.txid, e.reveal.txid]);
    expect(ids.map((a) => a.tagName)).toEqual(['SPAN', 'SPAN']);
    expect(ids[0].textContent).toBe(`${e.commit.txid.slice(0, 8)}…${e.commit.txid.slice(-8)}`);
    all(f, 'history-copy').forEach((b) => b.click()); await settle(f);
    expect(copied).toEqual([e.commit.txid, e.reveal.txid]);
    expect(all(f, 'history-copy-failed')).toHaveLength(0);
  });

  it.each([['refuses', () => Promise.reject(new Error('denied'))], ['is missing', () => { throw new TypeError('undefined'); }]])(
    'when the clipboard %s, the whole id stands there to be selected', async (_, writeText) => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const e = catEntry(1); store(e);
      const f = await show('cat-mint', MINE);
      all(f, 'history-copy')[0].click(); await settle(f);
      expect(texts(f, 'history-copy-failed')).toEqual([`Copying did not work. Select the text here and copy it yourself. ${e.tx.txid}`]);
    });

  it('an action that breaks says so in words, the cause goes to the console', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    store(catEntry(1));
    const f = await show('cat-mint', MINE);
    const cause = new Error('QuotaExceededError: raw');
    jest.spyOn(TestBed.inject(WalletHistoryService), 'resend').mockRejectedValueOnce(cause);
    all(f, 'history-action')[0].click(); await settle(f);
    expect(texts(f, 'history-failure')).toEqual(['This did not work just now. Try again in a moment.']);
    expect(error.mock.calls.flat()).toContain(cause);
    error.mockRestore();
  });

  it('text is shown as text, an image through <img>, a page not at all', async () => {
    const list = [inscribeEntry(1, {}, 'text/plain', '<b>x</b>'), inscribeEntry(2, {}, 'image/svg+xml', '<svg onload="alert(1)"/>'), inscribeEntry(3, {}, 'text/html', '<script>1</script>')];
    store(...list); list.forEach((e) => { where.set(e.commit.txid, 'mempool'); where.set(e.reveal.txid, 'mempool'); });
    const f = await show('inscribe', MINE);
    expect(texts(f, 'history-text')).toEqual(['<b>x</b>']);
    expect(all(f, 'history-image').map((i) => i.tagName)).toEqual(['IMG']);
    expect(all(f, 'history-tile')[2].textContent).toContain('No preview');
    expect((f.nativeElement as HTMLElement).querySelectorAll('iframe, script, b, [onload]')).toHaveLength(0);
  });

  it('a confirmed inscription shows its number and block, and is looked up once', async () => {
    const e = inscribeEntry(1); const reveal = Transaction.fromRaw(hex.decode(e.reveal.hex!), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true });
    store({ ...e, status: 'confirmed', commit: { txid: e.commit.txid, hex: null }, reveal: { txid: e.reveal.txid, hex: null } });
    electrs.getTransaction$.mockReturnValue(of({ txid: e.reveal.txid, vin: [{ witness: reveal.getInput(0).finalScriptWitness!.map((w) => hex.encode(w)) }], status: { block_height: 767430 } }));
    ord.getInscriptionNumber.mockReturnValue(of(12));
    const f = await show('inscribe', MINE);
    expect(texts(f, 'history-title')).toEqual(['Inscription #12']);
    expect(texts(f, 'history-height')).toEqual(['block 767430']);
    expect(texts(f, 'history-text')).toEqual(['Hello Bitcoin.']);
    expect(electrs.getTransaction$).toHaveBeenCalledTimes(1);
    expect(ord.getInscriptionNumber).toHaveBeenCalledWith(`${e.reveal.txid}i0`);
  });

  describe('an index that does not have the block yet', () => {
    const later = async (f: ComponentFixture<unknown>): Promise<void> => { jest.advanceTimersByTime(CLOCK_EVERY_MS); await settle(f); };
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['setTimeout', 'Date'] }));
    afterEach(() => jest.useRealTimers());

    const catTx = (txid: string): object => ({ txid, locktime: 21, fee: 200, weight: 400, size: 150, vin: [], vout: [], status: { confirmed: true, block_height: 100, block_hash: coin(5) } });
    const confirmedCats = (count: number): void => {
      store(...Array.from({ length: count }, (_, n) => catEntry(n + 1, { status: 'confirmed', tx: { txid: coin(n + 1), hex: null } })));
      electrs.getTransaction$.mockImplementation((txid: string) => of(catTx(txid)));
    };

    it('a cat: picture and block are there, its number is asked for only once cat21-ord has the block', async () => {
      confirmedCats(1); catNumber = 7; catHeight = 99;
      const f = await show('cat-mint', MINE);
      expect(catsAsked).toEqual([]);
      expect(texts(f, 'history-title')).toEqual(['Your cat']);
      expect(texts(f, 'history-height')).toEqual(['block 100']);
      expect(all(f, 'history-image')).toHaveLength(1);
      catHeight = 100;
      await later(f);
      expect(catsAsked).toEqual([`${coin(1)}i0`]);
      expect(texts(f, 'history-title')).toEqual(['Cat #7']);
      await later(f);
      expect(heightsAsked).toBe(2);
    });

    it.each([['far enough', 900_000, 5], ['silent', null, 0]])('five cats ask for the height once, cat21-ord is %s', async (_, height, numbers) => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      confirmedCats(5); catNumber = 7; catHeight = height;
      const f = await show('cat-mint', MINE);
      expect(heightsAsked).toBe(1);
      expect(catsAsked).toHaveLength(numbers);
      expect(error).toHaveBeenCalledTimes(height === null ? 1 : 0);
      expect(texts(f, 'history-height')).toEqual(Array(5).fill('block 100'));
      expect(all(f, 'history-image')).toHaveLength(5);
      catHeight = 900_000;
      await later(f);
      expect(texts(f, 'history-title')).toEqual(Array(5).fill('Cat #7'));
      expect(heightsAsked).toBe(height === null ? 2 : 1);
      error.mockRestore();
    });

    it('an index that has the block and no number: not asked again on this page, asked again on the next, nothing stored', async () => {
      confirmedCats(1);
      const before = localStorage.getItem(KEY);
      const f = await show('cat-mint', MINE);
      await later(f);
      expect(catsAsked).toHaveLength(1);
      expect(localStorage.getItem(KEY)).toBe(before);
      f.destroy();
      catNumber = 7;
      expect(texts(await show('cat-mint', MINE), 'history-title')).toEqual(['Cat #7']);
    });

    it('an inscription: the same, asked at ord', async () => {
      const e = inscribeEntry(1); store({ ...e, status: 'confirmed', commit: { txid: e.commit.txid, hex: null }, reveal: { txid: e.reveal.txid, hex: null } });
      electrs.getTransaction$.mockReturnValue(of({ txid: e.reveal.txid, vin: [], status: { block_height: 100 } }));
      ord.getIndexedHeight.mockReturnValue(of(99)); ord.getInscriptionNumber.mockReturnValue(of(12));
      const f = await show('inscribe', MINE);
      expect(ord.getInscriptionNumber).not.toHaveBeenCalled();
      expect(texts(f, 'history-title')).toEqual(['Your inscription']);
      ord.getIndexedHeight.mockReturnValue(of(100));
      await later(f);
      expect(texts(f, 'history-title')).toEqual(['Inscription #12']);
    });

    it('a height that cannot be read: picture and block stay, and it is asked again', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const e = inscribeEntry(1); store({ ...e, status: 'confirmed', commit: { txid: e.commit.txid, hex: null }, reveal: { txid: e.reveal.txid, hex: null } });
      electrs.getTransaction$.mockReturnValue(of({ txid: e.reveal.txid, vin: [], status: { block_height: 100 } }));
      ord.getIndexedHeight.mockReturnValue(throwError(() => new Error('503'))); ord.getInscriptionNumber.mockReturnValue(of(12));
      const f = await show('inscribe', MINE);
      expect(findings(f, 'history-tile')).toEqual(['confirmed']);
      expect(texts(f, 'history-height')).toEqual(['block 100']);
      expect(error).toHaveBeenCalledTimes(1);
      ord.getIndexedHeight.mockReturnValue(of(100));
      await later(f);
      expect(texts(f, 'history-title')).toEqual(['Inscription #12']);
      error.mockRestore();
    });
  });

  it('shows two rows of confirmed ones until all are asked for, and looks up only what it shows', async () => {
    store(...Array.from({ length: 8 }, (_, n) => catEntry(n + 1, { status: 'confirmed', tx: { txid: coin(n + 1), hex: null } })));
    electrs.getTransaction$.mockImplementation(() => EMPTY);
    const f = await show('cat-mint', MINE);
    expect(all(f, 'history-tile')).toHaveLength(6);
    expect(electrs.getTransaction$).toHaveBeenCalledTimes(6);
    expect(texts(f, 'history-more')).toEqual(['Show all 8']);
    all(f, 'history-more')[0].click(); await settle(f);
    expect(all(f, 'history-tile')).toHaveLength(8);
    expect(electrs.getTransaction$).toHaveBeenCalledTimes(8);
    expect(all(f, 'history-more')).toHaveLength(0);
  });

  it('"Show all" names exactly what is there after the click, cards and tiles, and hides only confirmed ones', async () => {
    const [lost, waits] = [catEntry(21), catEntry(22)]; where.set(waits.tx.txid, 'mempool');
    store(...Array.from({ length: 8 }, (_, n) => catEntry(n + 1, { status: 'confirmed', tx: { txid: coin(n + 1), hex: null } })), lost, waits);
    electrs.getTransaction$.mockImplementation(() => EMPTY);
    const f = await show('cat-mint', MINE);
    expect(findings(f, 'history-card')).toEqual(['missing']);
    expect(findings(f, 'history-tile')).toEqual(['waiting', ...Array(6).fill('confirmed')]);
    expect(texts(f, 'history-more')).toEqual(['Show all 10']);
    all(f, 'history-more')[0].click(); await settle(f);
    expect(all(f, 'history-card').length + all(f, 'history-tile').length).toBe(10);
  });

  it('an entry found in a block is stored as confirmed, and the next page load does not ask for its status again', async () => {
    const e = catEntry(1, { payer: null }); store(e); where.set(e.tx.txid, 'confirmed');
    await show('cat-mint', null);
    expect(readWalletHistory(JSON.parse(localStorage.getItem(KEY)!)).map((s) => s.status)).toEqual(['confirmed']);
    const calls = (globalThis.fetch as jest.Mock).mock.calls; calls.length = 0;
    const f = await show('cat-mint', null);
    expect(calls).toHaveLength(0);
    expect(findings(f, 'history-tile')).toEqual(['confirmed']);
  });

  it.each([
    ['cat-mint', 'mempool', 'waiting', 'Waiting for a block'], ['cat-mint', 'confirmed', 'confirmed', 'Confirmed'],
    ['inscribe', 'mempool', 'waiting', 'Waiting for a block'], ['inscribe', 'confirmed', 'confirmed', 'Confirmed'],
  ] as const)('%s that could not be confirmed, and the network has it after all (%s): %s', async (kind, at, finding, words) => {
    const e = kind === 'cat-mint' ? catEntry(1) : inscribeEntry(1);
    store(e); spentBy = { txid: coin(777), height: 90 };
    const f = await show(kind, MINE);
    expect(findings(f, 'history-card')).toEqual(['replaced-confirmed']);
    spentBy = null;
    for (const { txid } of e.kind === 'cat-mint' ? [e.tx] : [e.commit, e.reveal]) { where.set(txid, at); }
    await TestBed.inject(WalletHistoryService).sendMissing(); await settle(f);
    expect(findings(f, 'history-card')).toEqual([]);
    expect(findings(f, 'history-tile')).toEqual([finding]);
    expect(texts(f, 'history-state')).toEqual([words]);
    expect(readWalletHistory(JSON.parse(localStorage.getItem(KEY) ?? '[]')).map((s) => s.status)).toEqual([at === 'mempool' ? 'pending' : 'confirmed']);
  });

  describe('a page that stays open', () => {
    const asks = (): number => (globalThis.fetch as jest.Mock).mock.calls.length;
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['setTimeout', 'Date'] }));
    afterEach(() => jest.useRealTimers());
    /** The list on a page whose service runs, as the page shell starts it. */
    async function open(): Promise<ComponentFixture<WalletHistoryListComponent>> {
      const f = await show('cat-mint', MINE, false);
      void TestBed.inject(WalletHistoryService).start();
      await settle(f);
      return f;
    }
    const minute = async (f: ComponentFixture<unknown>): Promise<number> => {
      const before = asks();
      jest.advanceTimersByTime(WATCH_EVERY_MS); await settle(f);
      return asks() - before;
    };

    it('shows the block of a waiting mint, and asks no more once all are confirmed', async () => {
      const e = catEntry(1); store(e); where.set(e.tx.txid, 'mempool');
      const f = await open();
      expect(findings(f, 'history-tile')).toEqual(['waiting']);
      where.set(e.tx.txid, 'confirmed');
      expect(await minute(f)).toBeGreaterThan(0);
      expect(findings(f, 'history-tile')).toEqual(['confirmed']);
      expect(await minute(f)).toBe(0);
    });

    it('stops asking when the list is left', async () => {
      const e = catEntry(1); store(e); where.set(e.tx.txid, 'mempool');
      const f = await open();
      expect(await minute(f)).toBeGreaterThan(0);
      f.destroy();
      const before = asks();
      jest.advanceTimersByTime(WATCH_EVERY_MS * 3);
      await new Promise((r) => setTimeout(r, 20));
      expect(asks()).toBe(before);
    });

    it.each([['cannot be confirmed any more', 90, false], ['has a competitor', null, true]])('a mint that %s: asked for again is %s', async (_, height, again) => {
      store(catEntry(1)); spentBy = { txid: coin(777), height };
      const f = await open();
      expect(await minute(f) > 0).toBe(again);
    });

    it('a mint the node does not know is asked for, never sent', async () => {
      store(catEntry(1));
      const f = await open();
      for (let i = 0; i < 3; i++) { expect(await minute(f)).toBeGreaterThan(0); }
      expect(sent).toEqual([]);
      expect(texts(f, 'history-action')).toEqual(['Send again']);
    });

    it('details that cannot be read: the entry stays confirmed with its id, and they are asked for once a minute, not when another lookup ends', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      store(...[1, 2, 3].map((n) => catEntry(n, { status: 'confirmed', tx: { txid: coin(n), hex: null } })));
      const others: Subject<never>[] = [];
      let tries = 0;
      electrs.getTransaction$.mockImplementation((txid: string) => {
        if (txid === coin(1)) { tries++; return throwError(() => new Error('503')); }
        const s = new Subject<never>(); others.push(s); return s;
      });
      const f = await open();
      others.forEach((s) => s.error(new Error('503'))); await settle(f);
      TestBed.inject(WalletHistoryService).fileNames.set({}); await settle(f);
      expect(tries).toBe(1);
      expect(findings(f, 'history-tile')).toEqual(['confirmed', 'confirmed', 'confirmed']);
      expect(all(f, 'history-txid').map((a) => a.title)).toContain(coin(1));
      await minute(f);
      expect(tries).toBe(2);
      error.mockRestore();
    });
  });

  it('every waiting mint is shown, however many', async () => {
    const list = Array.from({ length: 11 }, (_, n) => catEntry(n + 1)); store(...list);
    list.forEach((e) => where.set(e.tx.txid, 'mempool'));
    const f = await show('cat-mint', MINE);
    expect(all(f, 'history-tile')).toHaveLength(11);
    expect(all(f, 'history-more')).toHaveLength(0);
  });

  it('looks up a few at a time, the next when one is done', async () => {
    store(...Array.from({ length: 6 }, (_, n) => catEntry(n + 1, { status: 'confirmed', tx: { txid: coin(n + 1), hex: null } })));
    const open: Subject<never>[] = [];
    electrs.getTransaction$.mockImplementation(() => { const s = new Subject<never>(); open.push(s); return s; });
    const f = await show('cat-mint', MINE);
    expect(open).toHaveLength(LOOKUPS_AT_ONCE);
    open[0].complete(); await settle(f);
    expect(open).toHaveLength(LOOKUPS_AT_ONCE + 1);
  });

  it('a name that cannot be read or stored never keeps an entry from being saved', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const kept: unknown[] = [];
    const storage: WalletHistoryStorage = {
      load: () => Promise.reject(new Error('unreadable')),
      save: async (h) => { kept.push(...(h as unknown[])); },
      exclusive: (work) => work(),
    };
    const e = inscribeEntry(1);
    await new FileNames(() => { throw new Error('no storage'); }, NAMES).naming(storage, () => 'note.txt').save([e]);
    expect(kept).toEqual([e]);
    const quota = { getItem: () => null, setItem: () => { throw new Error('full'); } } as unknown as Storage;
    await new FileNames(() => quota, NAMES).naming({ ...storage, load: async () => [] }, () => 'note.txt').save([e]);
    expect(kept).toEqual([e, e]);
    error.mockRestore();
  });

  it('names an inscribe by its file, only the one that is signed next, as plain text, and sends the name nowhere', async () => {
    const service = TestBed.inject(WalletHistoryService);
    const [before, named, after] = [inscribeEntry(1), inscribeEntry(2), inscribeEntry(3)];
    for (const e of [before, named, after]) { where.set(e.commit.txid, 'mempool'); where.set(e.reveal.txid, 'mempool'); }
    await service.stores.storage.save([before]);
    service.nameNext(['C:\\secret\\<b>note</b>.txt']);
    await service.stores.storage.save([named, before]);
    service.nameNext(null);
    await service.stores.storage.save([after, named, before]);
    const f = await show('inscribe', MINE);
    expect(texts(f, 'history-title')).toEqual(['Your inscription', 'b>.txt', 'Your inscription']);
    expect(JSON.parse(localStorage.getItem(NAMES)!)).toEqual({ [named.commit.txid]: 'b>.txt' });
    expect(JSON.stringify((globalThis.fetch as jest.Mock).mock.calls)).not.toContain('.txt');
    await service.stores.storage.save([after]);
    expect(JSON.parse(localStorage.getItem(NAMES)!)).toEqual({});
  });

  it('an inscribe whose first transaction was replaced keeps the name of its file, also while the next file is being signed', async () => {
    const service = TestBed.inject(WalletHistoryService);
    const names = (): unknown => JSON.parse(localStorage.getItem(NAMES) ?? '{}');
    const of = (n: number, contentId: string, coins: number[]) => inscribeEntry(n, { contentId, commitInputs: coins.map((c) => `${coin(c)}:0`) });
    const [first, raised, otherContent, otherCoin] = [of(1, 'one', [11]), of(2, 'one', [11, 12]), of(3, 'two', [11]), of(4, 'one', [13])];
    service.nameNext(['one.png']);
    await service.stores.storage.save([first]);
    service.nameNext(['next.png']);
    await service.stores.storage.save([raised, first]);
    expect(names()).toEqual({ [first.commit.txid]: 'one.png', [raised.commit.txid]: 'one.png' });
    service.nameNext(null);
    await service.stores.storage.save([otherCoin, otherContent, raised, first]);
    expect(names()).toEqual({ [first.commit.txid]: 'one.png', [raised.commit.txid]: 'one.png' });
  });

  it.each([['/home/me/a.png', 'a.png'], ['a\u202Egnp.exe', 'agnp.exe'], [`${'x'.repeat(60)}.png`, `${'x'.repeat(24)}…${'x'.repeat(11)}.png`], ['', '']])(
    'the file name %j is shown as %j', (name, shown) => { expect(shownFileName(name)).toBe(shown); });

  it('"today" becomes a date after midnight on a page that stays open', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 23, 23, 59, 30), doNotFake: ['setTimeout'] });
    try {
      const e = catEntry(1, { createdAt: new Date(2026, 11, 23, 14, 32).getTime() }); store(e); where.set(e.tx.txid, 'mempool');
      const f = await show('cat-mint', MINE);
      expect(texts(f, 'history-tile')[0]).toContain('sent today 14:32');
      jest.advanceTimersByTime(60_000); f.detectChanges();
      expect(texts(f, 'history-tile')[0]).toContain('sent 2026-12-23 14:32');
    } finally { jest.useRealTimers(); }
  });
});
