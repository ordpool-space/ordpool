/**
 * @test-kind component
 * Real:   the wallet menu with its popover, the SDK's sentence for an incomplete reading
 * Faked:  WalletService (a connected wallet), the SDK's feed of waiting mints, what WalletHistoryService holds, the xpub scan
 * Proves: the menu says that nothing waits only after a complete answer and when this browser knows of no waiting mint either, and says so when the answer is not complete; an address balance carries its fiat half
 */
import { HttpClient } from '@angular/common/http';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { By } from '@angular/platform-browser';
import { NgbPopover, NgbPopoverModule } from '@ng-bootstrap/ng-bootstrap';
import { Cat21Service, PENDING_MINTS_INCOMPLETE_SENTENCE, PendingMintsReading, WalletService } from 'ordpool-sdk';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { StateService } from '@app/services/state.service';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { WalletConnectComponent } from './wallet-connect.component';
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';
import { OrdpoolMomentComponent } from '../moment.component';

const MINT = { txid: 'ab'.repeat(32), seenAt: 1_700_000_000_000 } as unknown as PendingMintsReading['mints'][number];

describe('the waiting cats in the wallet menu', () => {
  let fixture: ComponentFixture<WalletConnectComponent>;
  let feed: Subject<PendingMintsReading>;
  let asked: jest.Mock;
  let conversions$: BehaviorSubject<Record<string, number> | null>;
  const entries = signal<readonly unknown[]>([]);
  const findings = signal<Record<string, string>>({});

  beforeEach(() => {
    feed = new Subject();
    conversions$ = new BehaviorSubject<Record<string, number> | null>(null);
    entries.set([]);
    findings.set({});
    asked = jest.fn(() => feed);
    TestBed.configureTestingModule({
      declarations: [WalletConnectComponent, RelativeUrlPipe],
      imports: [...ORDPOOL_FORMAT_PIPES, OrdpoolMomentComponent, NgbPopoverModule, RouterTestingModule],
      providers: [
        { provide: WalletService, useValue: {
          wallets$: of({ installedWallets: [], notInstalledWallets: [] }),
          connectedWallet$: of({ type: 'leather', ordinalsAddress: 'bc1pordinals', paymentAddress: 'bc1qpayment' }),
          walletConnectRequested$: new Subject<boolean>(), isMainnet$: of(true), networkMismatch$: of(false),
          expectedNetworkGroup: 'mainnet', network: 'mainnet',
        } },
        { provide: Cat21Service, useValue: { pendingMints$: asked } },
        { provide: cat21Config, useValue: { mempoolApiUrl: 'http://m', contentScan: { network: 'mainnet' } } },
        { provide: HttpClient, useValue: { get: jest.fn() } },
        { provide: WalletHistoryService, useValue: { entries, findings } },
        { provide: StateService, useValue: { network: '', conversions$, fiatCurrency$: of('USD'), env: { ROOT_NETWORK: '', BASE_MODULE: 'ordpool' } } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    fixture = TestBed.createComponent(WalletConnectComponent);
    fixture.detectChanges();
    fixture.debugElement.query(By.directive(NgbPopover)).injector.get(NgbPopover).open();
    fixture.detectChanges();
  });

  const all = (id: string): string[] => Array.from(document.querySelectorAll(`[data-testid="${id}"]`), (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
  const answer = (reading: PendingMintsReading): void => { feed.next(reading); fixture.detectChanges(); };

  it('says nothing before the first answer, and asks once for both addresses', () => {
    expect(document.body.textContent).toContain('Your pending cats');
    expect(all('pending-cats-none')).toEqual([]);
    expect(all('pending-cats-incomplete')).toEqual([]);
    expect(asked.mock.calls).toEqual([[['bc1pordinals', 'bc1qpayment']]]);
  });

  it('a complete empty answer: nothing waits', () => {
    answer({ mints: [], complete: true });
    expect(all('pending-cats-none')).toHaveLength(1);
    expect(all('pending-cats-none')[0]).toMatch(/^No pending CAT-21 mints right now\./);
    expect(all('pending-cats-incomplete')).toEqual([]);
  });

  describe('a mint this browser sent and the feed does not show yet', () => {
    const TXID = 'cd'.repeat(32);
    const sent = (over: object = {}): object => ({ kind: 'cat-mint', status: 'pending', tx: { txid: TXID, hex: '' }, recipients: ['bc1pordinals'], payer: 'bc1qpayment', ...over });
    const saysNone = (): boolean => { answer({ mints: [], complete: true }); return all('pending-cats-none').length === 1; };

    it('waits, so the menu does not say that nothing does', () => {
      entries.set([sent()]);
      expect(saysNone()).toBe(false);
    });

    it.each([
      ['is in a block', { status: 'confirmed' }],
      ['went to another wallet', { recipients: ['bc1pother'], payer: 'bc1qother' }],
      ['is an inscribe', { kind: 'inscribe', commit: { txid: TXID } }],
    ])('does not count when it %s', (_, over) => {
      entries.set([sent(over)]);
      expect(saysNone()).toBe(true);
    });

    it('counts while the node does not answer', () => {
      entries.set([sent()]);
      findings.set({ [TXID]: 'unavailable' });
      expect(saysNone()).toBe(false);
    });

    it('an exported one counts once the node has it, not before', () => {
      entries.set([sent({ status: 'exported' })]);
      expect(saysNone()).toBe(true);
      findings.set({ [TXID]: 'waiting' });
      fixture.detectChanges();
      expect(all('pending-cats-none')).toEqual([]);
    });

    it.each(['not-sent', 'missing', 'confirmed', 'replaced-confirmed'])('does not count once the node said %s', (finding) => {
      entries.set([sent()]);
      findings.set({ [TXID]: finding });
      expect(saysNone()).toBe(true);
    });
  });

  it('the funding addresses of an xpub show their balance with the fiat half, and in sats without a rate', () => {
    const address = (index: number) => ({ address: `bc1qaddress${index}`, publicKeyHex: '', path: `0/${index}`, chain: 0, index });
    const component = fixture.componentInstance;
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false;
    component.open();
    component.xpubMode = true;
    component.xpubScanResult = {
      scanned: [{ address: address(0), probe: { funded: false, fundedSats: 0 } }, { address: address(1), probe: { funded: true, fundedSats: 21_000, hasCat: true } }],
      ordinals: address(0), payment: address(1), ordinalsReason: 'default', paymentReason: 'funds',
    } as unknown as typeof component.xpubScanResult;
    const options = (): string[] => { fixture.detectChanges(); component.modalRef?.update({}); return Array.from(document.querySelectorAll('#xpubPayment option'), (o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim().split(', ').slice(2).join(', ')); };
    expect(options()).toEqual(['0 sats', '21 000 sats, cat']);
    conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
    expect(options()).toEqual(['0 sats ($0.00)', '21 000 sats ($10.50), cat']);
    component.modalRef?.dismiss();
  });

  it('the balance of the chosen funding address stands below the field and follows the choice', () => {
    const address = (index: number) => ({ address: `bc1qaddress${index}`, publicKeyHex: '', path: `0/${index}`, chain: 0, index });
    const component = fixture.componentInstance;
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false;
    component.open();
    component.xpubMode = true;
    component.xpubPaymentIndex = 1;
    component.xpubScanResult = {
      scanned: [{ address: address(0), probe: { funded: true, fundedSats: 21_000 } }, { address: address(1), probe: { funded: true, fundedSats: 1_000_000 } }, { address: address(2), probe: {} }],
      ordinals: address(0), payment: address(1), ordinalsReason: 'default', paymentReason: 'funds',
    } as unknown as typeof component.xpubScanResult;
    const balance = (): string[] => { fixture.detectChanges(); component.modalRef?.update({}); return Array.from(document.querySelectorAll('[data-testid="xpub-funding-balance"]'), (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()); };
    expect(balance()).toEqual(['0.01000000 BTC']);
    conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
    expect(balance()).toEqual(['0.01000000 BTC ($500.00)']);
    component.xpubPaymentIndex = 0;
    expect(balance()).toEqual(['21 000 sats ($10.50)']);
    component.xpubPaymentIndex = 2;
    expect(balance()).toEqual(['0 sats ($0.00)']);
    component.modalRef?.dismiss();
  });

  it.each([
    ['funds', 1, 'Auto-picked: the highest-funded address.'],
    ['default', 0, 'Auto-picked: receive address #0 (no funds detected in the scanned window).'],
  ])('the auto-picked note (%s) stands only while the address the scan picked is chosen', (paymentReason, picked, note) => {
    const address = (index: number) => ({ address: `bc1qaddress${index}`, publicKeyHex: '', path: `0/${index}`, chain: 0, index });
    const component = fixture.componentInstance;
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false;
    component.open();
    component.xpubMode = true;
    component.xpubPaymentIndex = picked;
    component.xpubScanResult = {
      scanned: [0, 1].map((index) => ({ address: address(index), probe: {} })),
      ordinals: address(0), payment: address(picked), ordinalsReason: 'default', paymentReason,
    } as unknown as typeof component.xpubScanResult;
    const notes = (): string[] => { fixture.detectChanges(); component.modalRef?.update({}); return Array.from(document.querySelectorAll('[data-testid="xpub-auto-picked"]'), (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()); };
    expect(notes()).toEqual([note]);
    component.xpubPaymentIndex = 1 - picked;
    expect(notes()).toEqual([]);
    component.xpubPaymentIndex = picked;
    expect(notes()).toEqual([note]);
    component.modalRef?.dismiss();
  });

  it('a waiting mint shows its shortened txid, with the whole one behind it', () => {
    answer({ mints: [MINT], complete: true });
    const id = document.querySelector('[data-testid="pending-cat-txid"]');
    expect(id?.textContent?.trim()).toBe('abababab\u2026abababab');
    expect(id?.getAttribute('title')).toBe(MINT.txid);
  });

  it('the list has a frame only while it holds a mint', () => {
    const frames = (): number => document.querySelectorAll('[data-testid="pending-cats-list"]').length;
    expect(frames()).toBe(0);
    answer({ mints: [], complete: true });
    expect(frames()).toBe(0);
    answer({ mints: [], complete: false });
    expect(frames()).toBe(0);
    answer({ mints: [MINT], complete: true });
    expect(frames()).toBe(1);
  });

  it('an incomplete empty answer does not say that nothing waits', () => {
    answer({ mints: [], complete: false });
    expect(all('pending-cats-none')).toEqual([]);
    expect(all('pending-cats-incomplete')).toEqual([PENDING_MINTS_INCOMPLETE_SENTENCE]);
  });

  it('an incomplete answer with a mint: the sentence stands once above it, until the next complete one', () => {
    answer({ mints: [MINT], complete: false });
    expect(all('pending-cat')).toHaveLength(1);
    expect(all('pending-cats-incomplete')).toEqual([PENDING_MINTS_INCOMPLETE_SENTENCE]);
    answer({ mints: [MINT], complete: true });
    expect(all('pending-cat')).toHaveLength(1);
    expect(all('pending-cats-incomplete')).toEqual([]);
    expect(all('pending-cats-none')).toEqual([]);
  });
});
