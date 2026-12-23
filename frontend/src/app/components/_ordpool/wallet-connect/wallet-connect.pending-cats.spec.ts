/**
 * @test-kind component
 * Real:   the wallet menu with its popover, the SDK's sentence for an incomplete reading
 * Faked:  WalletService (a connected wallet) and the SDK's feed of waiting mints
 * Proves: the menu says that nothing waits only after a complete answer, and says so when the answer is not complete
 */
import { HttpClient } from '@angular/common/http';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { By } from '@angular/platform-browser';
import { NgbPopover, NgbPopoverModule } from '@ng-bootstrap/ng-bootstrap';
import { Cat21Service, PENDING_MINTS_INCOMPLETE_SENTENCE, PendingMintsReading, WalletService } from 'ordpool-sdk';
import { of, Subject } from 'rxjs';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { StateService } from '@app/services/state.service';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { WalletConnectComponent } from './wallet-connect.component';

const MINT = { txid: 'ab'.repeat(32), seenAt: 1_700_000_000_000 } as unknown as PendingMintsReading['mints'][number];

describe('the waiting cats in the wallet menu', () => {
  let fixture: ComponentFixture<WalletConnectComponent>;
  let feed: Subject<PendingMintsReading>;
  let asked: jest.Mock;

  beforeEach(() => {
    feed = new Subject();
    asked = jest.fn(() => feed);
    TestBed.configureTestingModule({
      declarations: [WalletConnectComponent, RelativeUrlPipe, ShortenStringPipe],
      imports: [NgbPopoverModule, RouterTestingModule],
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
        { provide: StateService, useValue: { network: '', conversions$: of(null), fiatCurrency$: of('USD'), env: { ROOT_NETWORK: '', BASE_MODULE: 'ordpool' } } },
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
