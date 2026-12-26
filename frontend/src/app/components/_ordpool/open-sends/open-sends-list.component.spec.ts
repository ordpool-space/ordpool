import { CommonModule } from '@angular/common';
import { Component, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, RouterModule } from '@angular/router';
import { Cat21Service, KEEP_FIRST_FEE, Network, ONLY_COPY_QUESTION, OPEN_SEND_SENT, OpenSends, shortenIdentifier } from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { OpenSendsListComponent } from './open-sends-list.component';
import { OpenSendsService } from './open-sends.service';

/**
 * Real:   the list, its service, the wallet history service and the SDK's OpenSends
 * Faked:  the clipboard; the node is never asked, because the first question comes 15 seconds after an entry
 * Proves: every entry is told once, in one place, and the only copy of a transaction is not lost by a click
 */
@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStub implements PipeTransform { transform(v: string): string { return v; } }

@Component({ template: '', standalone: false })
class EmptyPage {}

const MAY_BE_OUT = 'It may have been sent.';
const PAYER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const [COMMIT, REVEAL, HEX] = ['a'.repeat(64), 'b'.repeat(64), '02beef'];
type Send = Parameters<OpenSends['add']>[0];

const mint = (over: Partial<Send> = {}): Send =>
  ({ action: 'mint', state: 'unclear', sentence: MAY_BE_OUT, network: Network.Mainnet, sendingAddress: PAYER, coins: [], txid: 'c'.repeat(64), isTxidFixed: true, ...over });
const inscribe = (over: Partial<Send> = {}): Send =>
  mint({ action: 'inscribe', txid: COMMIT, second: { txid: REVEAL, hex: HEX }, isStored: true, ...over });

describe('OpenSendsListComponent', () => {
  let fixture: ComponentFixture<OpenSendsListComponent>;
  let service: OpenSendsService;
  let history: WalletHistoryService;
  let writeText: jest.Mock<Promise<void>, [string]>;
  let asked: jest.Mock;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    jest.useFakeTimers();
    asked = jest.fn(async () => { throw new Error('no node here'); });
    globalThis.fetch = asked as unknown as typeof fetch;
    writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    TestBed.configureTestingModule({
      declarations: [OpenSendsListComponent, RelativeUrlStub, EmptyPage],
      imports: [CommonModule, RouterModule],
      providers: [provideRouter([{ path: '**', component: EmptyPage }]), { provide: bitcoinNetwork, useValue: 'mainnet' }, { provide: Cat21Service, useValue: { mempoolApiUrl: 'http://node.test.invalid' } }],
    });
    service = TestBed.inject(OpenSendsService);
    history = TestBed.inject(WalletHistoryService);
    fixture = TestBed.createComponent(OpenSendsListComponent);
    fixture.detectChanges();
  });
  afterEach(() => { expect(asked).not.toHaveBeenCalled(); globalThis.fetch = realFetch; jest.useRealTimers(); Reflect.deleteProperty(navigator, 'clipboard'); });

  const all = (id: string): HTMLElement[] => { fixture.detectChanges(); return [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]; };
  const texts = (id: string): string[] => all(id).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
  const click = async (id: string): Promise<void> => { all(id)[0].click(); await Promise.resolve(); await Promise.resolve(); fixture.detectChanges(); };

  it('is not there without an entry', () => {
    expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe('');
  });

  it('an unclear send: the sentence, who paid, and an id to copy instead of a link to an empty page', async () => {
    service.sends.add(mint());
    expect(texts('open-send-sentence')).toEqual([MAY_BE_OUT]);
    expect(texts('open-send-address')).toEqual([shortenIdentifier(PAYER)]);
    expect(all('open-send-address')[0].title).toBe(PAYER);
    expect(all('open-send-address')[0].getAttribute('href')).toBe(`/address/${PAYER}`);
    expect(all('open-send-txid')[0].title).toBe('c'.repeat(64));
    expect(all('open-send-txid')[0].hasAttribute('href')).toBe(false);
    expect(all('open-send-fee-warning')).toHaveLength(0);
    await click('open-send-copy-txid');
    expect(writeText.mock.calls).toEqual([['c'.repeat(64)]]);
    expect(texts('open-send-copy-txid')).toEqual(['Copied']);
  });

  it('a refused clipboard shows the whole id to select', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    service.sends.add(mint());
    await click('open-send-copy-txid');
    expect(texts('open-send-copy-failed')).toEqual([`Copying did not work. Select the text here and copy it yourself. ${'c'.repeat(64)}`]);
  });

  it('a sent one links to its transaction', () => {
    service.sends.add(mint({ state: 'sent' }));
    expect(texts('open-send-sentence')).toEqual([OPEN_SEND_SENT]);
    expect(all('open-send-txid')[0].getAttribute('href')).toBe(`/tx/${'c'.repeat(64)}`);
  });

  it('goes when it is closed, and only that one', async () => {
    service.sends.add(mint());
    service.sends.add(mint({ txid: 'd'.repeat(64), sentence: 'The newer one.' }));
    expect(texts('open-send-sentence')).toEqual(['The newer one.', MAY_BE_OUT]);
    await click('open-send-close');
    expect(texts('open-send-sentence')).toEqual([MAY_BE_OUT]);
  });

  it('an inscribe says to leave the fee of its first transaction alone', () => {
    service.sends.add(inscribe());
    expect(texts('open-send-fee-warning')).toEqual([KEEP_FIRST_FEE]);
    expect(all('open-send-copy-second')).toHaveLength(0);
  });

  it('what the form says itself is left out, the newest entry with that sentence only', () => {
    service.sends.add(mint());
    service.sends.add(mint({ txid: 'd'.repeat(64) }));
    service.toldByForm.set({ sentence: MAY_BE_OUT, boxed: null });
    expect(all('open-send-txid').map((e) => e.title)).toEqual(['c'.repeat(64)]);
    service.toldByForm.set({ sentence: '', boxed: 'c'.repeat(64) });
    expect(all('open-send-txid').map((e) => e.title)).toEqual(['d'.repeat(64)]);
    service.toldByForm.set(null);
    expect(all('open-send')).toHaveLength(2);
  });

  it('a reveal that could not be sent has its own notice, not a second one here', () => {
    service.sends.add(inscribe());
    history.stranded.set([{ commitTxId: COMMIT, revealTxId: REVEAL, revealHex: HEX }]);
    expect(all('open-send')).toHaveLength(0);
  });

  it('a card in the list of past ones speaks alone, but never hides that a transaction is out', () => {
    service.sends.add(mint());
    service.toldByCards.set(['c'.repeat(64)]);
    expect(all('open-send')).toHaveLength(0);
    service.sends.add(mint({ txid: 'd'.repeat(64), state: 'sent' }));
    service.toldByCards.set(['c'.repeat(64), 'd'.repeat(64)]);
    expect(texts('open-send-sentence')).toEqual([OPEN_SEND_SENT]);
  });

  it('news about an entry makes the past ones look again, an entry that only arrives does not', () => {
    const again = jest.spyOn(history, 'lookAgain').mockImplementation(() => undefined);
    service.sends.add(mint());
    expect(again).not.toHaveBeenCalled();
    service.sends.close(service.list()[0].id);
    expect(again).toHaveBeenCalledTimes(1);
  });

  describe('the only copy of a second transaction', () => {
    const leaving = (): boolean => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    beforeEach(() => { service.sends.add(inscribe({ isStored: false })); });

    it('is copied whole, and then the browser lets the page go', async () => {
      expect(leaving()).toBe(true);
      await click('open-send-copy-second');
      expect(writeText.mock.calls).toEqual([[HEX]]);
      expect(texts('open-send-copy-second')).toEqual(['Copied']);
      expect(leaving()).toBe(false);
    });

    it('is there to select when the clipboard refuses, and still counts as the only one', async () => {
      writeText.mockRejectedValueOnce(new Error('denied'));
      await click('open-send-copy-second');
      expect((all('open-send-second-hex')[0] as HTMLTextAreaElement).value).toBe(HEX);
      expect(leaving()).toBe(true);
    });

    it('closing asks first, "Keep it" keeps it, "Close anyway" gives it up', async () => {
      await click('open-send-close');
      expect(texts('open-send-question')[0]).toContain(ONLY_COPY_QUESTION.question);
      expect(all('open-send')).toHaveLength(1);
      await click('open-send-keep');
      expect(all('open-send-question')).toHaveLength(0);
      expect(all('open-send')).toHaveLength(1);
      await click('open-send-close');
      await click('open-send-close-anyway');
      expect(all('open-send')).toHaveLength(0);
      expect(history.unsaved()).toEqual([]);
      expect(leaving()).toBe(false);
    });

    it('is nobody\'s concern any more once the pair is out', () => {
      service.sends.add(inscribe({ state: 'sent', isStored: false }));
      expect(texts('open-send-sentence')).toEqual([OPEN_SEND_SENT]);
      expect(all('open-send-copy-second')).toHaveLength(0);
      expect(history.unsaved()).toEqual([]);
      expect(leaving()).toBe(false);
    });
  });
});
