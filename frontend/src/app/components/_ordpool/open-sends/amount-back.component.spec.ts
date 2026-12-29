import { CommonModule } from '@angular/common';
import { Component, Input, Output, EventEmitter, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { provideRouter, RouterModule } from '@angular/router';
import { amountBackToLine, AMOUNT_BACK_SENT, AmountBackPreview, Cat21Service, CatUtxoContent, COST_LINE_LABELS, GET_AMOUNT_BACK, LEDGER_LABELS, OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_INSCRIBE_REPLACED, UtxoContentScanner } from 'ordpool-sdk';
import { BehaviorSubject, of, ReplaySubject } from 'rxjs';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { StateService } from '../../../services/state.service';
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { SignedRevealNoticeComponent } from '../inscribe-mint/signed-reveal-notice.component';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { AmountBackComponent, ASK_AFTER_TYPING_MS, READ_AGAIN_AFTER_MS } from './amount-back.component';
import { AMOUNT_LEFT, esploraOf, Impossible, impossibleInscribe, ORDINALS_ADDRESS, outputOf, parsed, PAYMENT_ADDRESS } from './amount-left.fixture';
import { OpenSendsListComponent } from './open-sends-list.component';
import { OpenSendsService } from './open-sends.service';

/**
 * Real:   the notice that starts it on every page, the list, the panel, both services and the SDK with its key, signatures and node client; the stored entry and the transactions
 * Faked:  esplora's answers (fetch), what is on the coin, the fee feed
 * Proves: a page opened later, without a wallet, offers the amount of an impossible inscription, says what arrives where and for which fee, and one click sends exactly that; nothing is sent while the coin cannot be read or before what would go to the miner is confirmed; the one-time key is on no page and in no log
 */
@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStub implements PipeTransform { transform(v: string): string { return v; } }
@Component({ template: '', standalone: false })
class EmptyPage {}
@Component({ selector: 'app-ordpool-fees-box-clickable', template: '', standalone: false })
class FeesBoxStub { @Input() fieldText: string | null = null; @Output() feeClicked = new EventEmitter<number>(); }
@Component({ selector: 'app-asset-list', template: '', standalone: false })
class AssetListStub { @Input() list: unknown; @Input() testId = ''; }

const NODE = 'http://node.test.invalid';
const KEY = 'ordpool-wallet-history-mainnet';
const NOTHING: CatUtxoContent = { indexed: true, spent: false, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, assets: [] } as CatUtxoContent;
const INSCRIPTION = `${'a'.repeat(64)}i0`;
const inscriptionAt = (coin: string, offset: number) => ({
  verdict: { verdict: 'has-assets', assets: { inscriptionIds: [INSCRIPTION], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } },
  content: { ...NOTHING, assets: [{ kind: 'inscription', inscriptionId: INSCRIPTION, number: null, sat: null, satpoint: `${coin}:${offset}` }] } as unknown as CatUtxoContent,
});

describe('"Get the amount back"', () => {
  const realFetch = globalThis.fetch;
  let cases = 0;
  let impossible: Impossible;
  let known: Set<string>;
  let sent: string[];
  let refusal: string | null;
  let coin: { verdict: unknown; content: CatUtxoContent } | null;
  let fees: ReplaySubject<{ fastestFee: number }>;
  let logged: jest.SpyInstance;
  let fixture: ComponentFixture<OpenSendsListComponent>;
  let service: OpenSendsService;

  const unread = (): never => { throw new Error('ord does not answer'); };
  const scanner = {
    classify: async () => (coin ?? unread()).verdict,
    inspectCatUtxo: async () => (coin ?? unread()).content,
  };

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    [known, sent, refusal, coin, fees] = [new Set(), [], null, { verdict: 'clean', content: NOTHING }, new ReplaySubject(1)];
    keep(impossibleInscribe(++cases));
    logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(`${NODE}/api`, '');
      let answer = esploraOf(impossible, known)(path);
      if (init?.method === 'POST') {
        if (path !== '/tx') { throw new Error(`unexpected request in spec: ${path}`); }
        const raw = String(init.body);
        answer = refusal === null ? { status: 200, body: parsed(raw).id } : { status: 400, body: refusal };
        if (refusal === null) { sent.push(raw); known.add(parsed(raw).id); }
      }
      return { ok: answer.status === 200, status: answer.status, text: async () => answer.body, json: async () => JSON.parse(answer.body) };
    }) as unknown as typeof fetch;
  });
  afterEach(() => { TestBed.resetTestingModule(); globalThis.fetch = realFetch; jest.restoreAllMocks(); jest.useRealTimers(); localStorage.clear(); });

  /** What the browser stored before the page opens. */
  function keep(inscribe: Impossible): void {
    impossible = inscribe;
    localStorage.setItem(KEY, JSON.stringify([impossible.entry]));
  }

  /** A page load. Nobody connects a wallet. */
  async function openPage(): Promise<void> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      declarations: [OpenSendsListComponent, AmountBackComponent, AssetConsentComponent, SignedRevealNoticeComponent, RelativeUrlStub, EmptyPage, FeesBoxStub, AssetListStub],
      imports: [CommonModule, FormsModule, RouterModule],
      providers: [
        provideRouter([{ path: '**', component: EmptyPage }]), { provide: bitcoinNetwork, useValue: 'mainnet' }, { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
        { provide: UtxoContentScanner, useValue: scanner },
        { provide: StateService, useValue: { recommendedFees$: fees, conversions$: of({ USD: 100_000, time: Date.now() / 1000 }), fiatCurrency$: new BehaviorSubject('USD'), network: '' } },
      ],
    });
    TestBed.createComponent(SignedRevealNoticeComponent).detectChanges();
    service = TestBed.inject(OpenSendsService);
    fixture = TestBed.createComponent(OpenSendsListComponent);
    await pass(0);
  }
  /** Time passes, and what it set off is on the screen. */
  async function pass(ms: number): Promise<void> { fixture.detectChanges(); await jest.advanceTimersByTimeAsync(ms); await jest.advanceTimersByTimeAsync(1); fixture.detectChanges(); }
  const all = (id: string): HTMLElement[] => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
  const texts = (id: string): string[] => all(id).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
  const button = (): HTMLButtonElement => all('amount-back-button')[0] as HTMLButtonElement;
  async function setFee(text: string): Promise<void> {
    const field = all('amount-back-fee-rate')[0] as HTMLInputElement;
    field.value = text;
    field.dispatchEvent(new Event('input'));
    await pass(ASK_AFTER_TYPING_MS);
  }
  /** The SDK's sentence for the entry on the screen at this fee rate, which has to be blocked for this reason. */
  async function sdkSays(blockedBy: AmountBackPreview['blockedBy'], rate: number): Promise<string | null> {
    const view = await service.sends.previewAmountBack(service.list()[0].id, rate);
    expect(view?.blockedBy).toBe(blockedBy);
    expect(view?.blocked).toMatch(/\S/);
    return view?.blocked ?? null;
  }
  async function offered(rate = 2): Promise<void> {
    fees.next({ fastestFee: rate });
    await openPage();
    await pass(ASK_AFTER_TYPING_MS);
  }

  it('a page opened later, without a wallet: what arrives where, for which fee, and one click sends exactly that', async () => {
    await offered(2);
    expect(texts('open-send-sentence')).toEqual([OPEN_INSCRIBE_AMOUNT_LEFT]);
    expect((all('amount-back-fee-rate')[0] as HTMLInputElement).value).toBe('2');
    expect(texts('amount-back-button')).toEqual([GET_AMOUNT_BACK]);
    const view = await service.sends.previewAmountBack(service.list()[0].id, 2);
    if (!view || view.blocked !== null) { throw new Error('the amount can be had'); }
    expect(view.amountSats + view.feeSats).toBe(AMOUNT_LEFT);
    expect(texts('amount-back-amount')[0].replace(/\D/g, '')).toContain(String(view.amountSats));
    expect(texts('amount-back-amount')[0]).toContain('$');
    expect(texts('amount-back-fee')[0]).toMatch(new RegExp(`^${view.feeSats} sats \\(\\$`));
    expect(all('amount-back-address')[0].title).toBe(PAYMENT_ADDRESS);
    // Shortened as the SDK gives it, and the link leads to the full address without a pointer.
    const to = amountBackToLine(PAYMENT_ADDRESS);
    expect([texts('amount-back-to'), texts('amount-back-address')]).toEqual([[to.label], [to.short]]);
    expect(all('amount-back-address')[0].getAttribute('href')).toBe(`/address/${PAYMENT_ADDRESS}`);
    // Amount, fee, address: cubes tells it in the same order.
    expect([...(fixture.nativeElement as HTMLElement).querySelectorAll('.amount-back dt')].map((e) => e.textContent)).toEqual([COST_LINE_LABELS.receive, LEDGER_LABELS.networkFee, 'To']);
    expect(sent).toEqual([]);

    button().click();
    await pass(0);
    expect(sent.map(outputOf)).toEqual([{ address: PAYMENT_ADDRESS, sats: view.amountSats }]);
    expect(texts('open-send-sentence')).toEqual([AMOUNT_BACK_SENT]);
    expect(all('open-send-txid')[0].getAttribute('href')).toBe(`/tx/${parsed(sent[0]).id}`);
    expect(all('amount-back')).toHaveLength(0);

    // The next page knows that it is on its way.
    await openPage();
    expect(texts('open-send-sentence')).toEqual([AMOUNT_BACK_SENT]);
    expect(all('amount-back')).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  it('another fee rate is asked for before the button works again, and that one is sent', async () => {
    await offered(2);
    const before = texts('amount-back-amount')[0];
    const field = all('amount-back-fee-rate')[0] as HTMLInputElement;
    field.value = '10';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
    expect(texts('amount-back-amount')).toEqual([]);
    await pass(ASK_AFTER_TYPING_MS);
    expect(texts('amount-back-amount')[0]).not.toBe(before);
    button().click();
    await pass(0);
    const [{ sats }] = sent.map(outputOf);
    expect(AMOUNT_LEFT - sats).toBe(10 * parsed(sent[0]).vsize);
  });

  it('a fee rate that is none says so, and nothing can be sent', async () => {
    await offered(2);
    await setFee('0');
    expect(texts('amount-back-fee-error')).toEqual([expect.stringMatching(/\S/)]);
    expect(button().disabled).toBe(true);
  });

  it('a recommendation never replaces the rate the person set', async () => {
    await openPage();
    expect(all('amount-back-fee-error')).toHaveLength(0);
    expect(button().disabled).toBe(true);
    await setFee('3');
    fees.next({ fastestFee: 40 });
    await pass(ASK_AFTER_TYPING_MS);
    expect((all('amount-back-fee-rate')[0] as HTMLInputElement).value).toBe('3');
  });

  it('a coin that cannot be read: the reason, no button, and it is read again by itself', async () => {
    coin = null;
    await offered(2);
    expect(texts('amount-back-blocked')).toEqual([await sdkSays('unread', 2)]);
    expect(logged.mock.calls).toEqual([['[amount back] the coin could not be read:', expect.stringContaining(impossible.coinOfTheAmount)]]);
    expect(texts('amount-back-amount')).toEqual([]);
    expect(button().disabled).toBe(true);
    coin = { verdict: 'clean', content: NOTHING };
    await pass(READ_AGAIN_AFTER_MS);
    expect(texts('amount-back-blocked')).toEqual([]);
    expect(button().disabled).toBe(false);
  });

  it('a fee that is too high: the reason, no amount and no button, nothing is asked again by itself, and a lower fee rate brings it back', async () => {
    await offered(200);
    expect(texts('amount-back-blocked')).toEqual([await sdkSays('fee', 200)]);
    expect(['amount-back-amount', 'amount-back-fee', 'amount-back-address'].flatMap(texts)).toEqual([]);
    expect(button().disabled).toBe(true);
    expect(texts('open-send-sentence')).toEqual([OPEN_INSCRIBE_AMOUNT_LEFT]);
    const asked = jest.spyOn(service.sends, 'previewAmountBack');
    await pass(4 * READ_AGAIN_AFTER_MS);
    expect(asked).not.toHaveBeenCalled();
    // Nothing is broken, so nothing is logged.
    expect(logged).not.toHaveBeenCalled();
    await setFee('2');
    expect(texts('amount-back-blocked')).toEqual([]);
    expect(button().disabled).toBe(false);
  });

  it('an amount too small at any fee rate: the reason, no button at the lowest rate either, nothing is asked again by itself, and the entry no longer says it can be had', async () => {
    keep(impossibleInscribe(++cases, 300));
    await offered(2);
    expect(texts('amount-back-blocked')).toEqual([await sdkSays('too-small', 2)]);
    expect(texts('open-send-sentence')).toEqual([OPEN_INSCRIBE_REPLACED]);
    expect(button().disabled).toBe(true);
    const asked = jest.spyOn(service.sends, 'previewAmountBack');
    await pass(4 * READ_AGAIN_AFTER_MS);
    expect(asked).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    await setFee('0.1');
    expect(texts('amount-back-blocked')).toEqual([await sdkSays('too-small', 0.1)]);
    expect(button().disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('an inscription in front stays the person\'s: it goes to the ordinals address, without a question', async () => {
    coin = inscriptionAt(impossible.coinOfTheAmount, 0);
    await offered(2);
    expect(all('amount-back-address')[0].title).toBe(ORDINALS_ADDRESS);
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    button().click();
    await pass(0);
    expect(sent.map((raw) => outputOf(raw).address)).toEqual([ORDINALS_ADDRESS]);
  });

  it('an inscription at the end would go to the miner: named, and only a tick lets it go', async () => {
    coin = inscriptionAt(impossible.coinOfTheAmount, AMOUNT_LEFT - 1);
    await offered(2);
    const box = (): HTMLInputElement[] => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(box().map((b) => b.checked)).toEqual([false]);
    expect((fixture.nativeElement as HTMLElement).querySelector('app-asset-consent')?.textContent).toMatch(/inscription/i);
    expect(button().disabled).toBe(true);
    box()[0].click();
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
    // Another fee is another question.
    await setFee('3');
    expect(box().map((b) => b.checked)).toEqual([false]);
    expect(button().disabled).toBe(true);
    box()[0].click();
    fixture.detectChanges();
    button().click();
    await pass(0);
    expect(sent).toHaveLength(1);
  });

  it('the node refuses: the person reads why, nothing is lost, and the next click goes through', async () => {
    await offered(2);
    refusal = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 10 < 111"}';
    button().click();
    await pass(ASK_AFTER_TYPING_MS);
    expect(texts('amount-back-failure')).toEqual([expect.stringMatching(/fee rate/)]);
    expect(texts('open-send-sentence')).toEqual([OPEN_INSCRIBE_AMOUNT_LEFT]);
    expect(button().disabled).toBe(false);
    refusal = null;
    button().click();
    await pass(0);
    expect(sent).toHaveLength(1);
    expect(texts('open-send-sentence')).toEqual([AMOUNT_BACK_SENT]);
  });

  it('a coin that cannot be read at the click any more: nothing is sent, the reason is told once, and it is read again by itself', async () => {
    await offered(2);
    coin = null;
    button().click();
    await pass(0);
    await pass(ASK_AFTER_TYPING_MS);
    expect(sent).toEqual([]);
    expect([...texts('amount-back-blocked'), ...texts('amount-back-failure')]).toEqual([await sdkSays('unread', 2)]);
    expect(button().disabled).toBe(true);
    coin = { verdict: 'clean', content: NOTHING };
    await pass(READ_AGAIN_AFTER_MS);
    expect(button().disabled).toBe(false);
  });

  it('nothing hides it: neither a card, nor the form, nor the box of an unsent reveal', async () => {
    await offered(2);
    const history = TestBed.inject(WalletHistoryService);
    service.toldByCards.set([impossible.entry.commit.txid]);
    service.toldByForm.set({ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, boxed: impossible.entry.commit.txid });
    history.stranded.set([{ commitTxId: impossible.entry.commit.txid, revealTxId: impossible.entry.reveal.txid, revealHex: impossible.entry.reveal.hex }]);
    fixture.detectChanges();
    expect(all('amount-back')).toHaveLength(1);
  });

  it('the key is in the storage and nowhere a person or a log could show it', async () => {
    await offered(2);
    refusal = 'refused';
    button().click();
    await pass(0);
    expect(localStorage.getItem(KEY)).toContain(impossible.oneTimeKey);
    expect((fixture.nativeElement as HTMLElement).outerHTML).not.toContain(impossible.oneTimeKey);
    const history = TestBed.inject(WalletHistoryService);
    expect(JSON.stringify([service.list(), history.entries(), history.unsaved(), history.stranded()])).not.toContain(impossible.oneTimeKey);
    expect(logged).toHaveBeenCalled();
    const inError = (e: unknown): string => (e instanceof Error ? `${e.message} ${e.stack} ${inError((e as { cause?: unknown }).cause)}` : JSON.stringify(e) ?? '');
    expect(logged.mock.calls.flat().map(inError).join(' ')).not.toContain(impossible.oneTimeKey);
  });
});
