/**
 * Tests the watch-only (xpub) connect flow on the wallet picker. The SUT is
 * the component's logic; its collaborators (the SDK WalletService, HttpClient,
 * NgbModal, and the pure `scanWatchOnly` helper) are mocked. `ordpool-sdk` is
 * mocked at the module boundary both to inject a stub WalletService and to
 * dodge the sats-connect ESM chain, exactly as the sibling cat21-mint spec
 * does. The component is built via runInInjectionContext so we exercise the
 * connect logic without compiling the heavy template.
 */
jest.mock('ordpool-sdk', () => ({
  // The connect dialog's rows and groups: the SDK's real walletPickerView,
  // observed, so the grouping the dialog shows is the SDK's own.
  walletPickerView: jest.fn(jest.requireActual(
    require('path').join(require.resolve('ordpool-sdk/core'), '..', 'wallet', 'wallet-picker.js'),
  ).walletPickerView),
  // The real WalletRequestError class, so connectFailure()'s `instanceof` check
  // and `walletMessage` read run against the shape the component imports.
  WalletRequestError: jest.requireActual(
    require('path').join(require.resolve('ordpool-sdk/core'), '..', 'wallet', 'wallet-error.js'),
  ).WalletRequestError,
  Cat21Service: class Cat21Service {},
  WalletService: class WalletService {},
  KnownOrdinalWallets: {},
  KnownOrdinalWalletType: { xverse: 'xverse', xpub: 'xpub', leather: 'leather' },
  WalletCapability: {
    Cat21Mint: 'cat21-mint',
    Cat21Transfer: 'cat21-transfer',
    Cat21BidCreate: 'cat21-bid-create',
    Cat21BidAccept: 'cat21-bid-accept',
    Inscription: 'inscription',
    InscriptionParentChild: 'inscription-parent-child',
    SignMessage: 'sign-message',
  },
  WalletPlatform: { Desktop: 'desktop', Mobile: 'mobile' },
  CapabilitySupport: { Proven: 'proven', Adapter: 'adapter', Unsupported: 'unsupported' },
  scanWatchOnly: jest.fn(),
  makeWatchOnlyProbe: jest.fn(() => jest.fn()),
  CONNECT_BUTTON_LABEL: 'Connect',
  CONNECT_BUTTON_ACCESSIBLE_NAME: 'Connect a wallet',
  CONNECT_PANEL_HEADING: 'Connect a wallet',
}));

import { ChangeDetectorRef } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Observable, Subject, of, throwError } from 'rxjs';

import {
  Cat21Service,
  KnownOrdinalWalletType,
  WalletCapability,
  WalletService,
  makeWatchOnlyProbe,
  scanWatchOnly,
  walletPickerView,
} from 'ordpool-sdk';

import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { WalletConnectComponent, connectFailure } from './wallet-connect.component';
import { WalletRequestError } from 'ordpool-sdk';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '@app/services/state.service';

/** The SDK config the app provides; the watch-only probe takes its content-scan setting from it. */
const SDK_CONFIG = { mempoolApiUrl: 'http://m', cat21ApiUrl: 'http://c', ordApiUrl: 'http://o', cat21OrdApiUrl: 'http://co', contentScan: { network: 'mainnet' } };

/** Flush pending promise microtasks + one macrotask so `from(Promise)` emits. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A two-address scan result the review step renders + connects from. */
function fakeScan() {
  return {
    scanned: [
      { address: { address: 'addr0', publicKeyHex: 'pk0', path: '0/0', chain: 0, index: 0 }, probe: { funded: false, fundedSats: 0 } },
      { address: { address: 'addr1', publicKeyHex: 'pk1', path: '0/1', chain: 0, index: 1 }, probe: { funded: true, fundedSats: 5000 } },
    ],
    ordinals: { address: 'addr0', publicKeyHex: 'pk0', path: '0/0', chain: 0, index: 0 },
    payment: { address: 'addr1', publicKeyHex: 'pk1', path: '0/1', chain: 0, index: 1 },
    ordinalsReason: 'default',
    paymentReason: 'funds',
  };
}

describe('WalletConnectComponent watch-only (xpub) flow', () => {

  let walletService: {
    wallets$: unknown;
    connectedWallet$: unknown;
    walletConnectRequested$: Subject<boolean>;
    isMainnet$: unknown;
    networkMismatch$: unknown;
    expectedNetworkGroup: string;
    network: string;
    connectFakeWallet: jest.Mock;
    connectFromScan: jest.Mock;
  };
  let http: { get: jest.Mock };
  let component: WalletConnectComponent;

  beforeEach(() => {
    (scanWatchOnly as jest.Mock).mockReset();
    walletService = {
      wallets$: of({ installedWallets: [], notInstalledWallets: [] }),
      connectedWallet$: of(null),
      walletConnectRequested$: new Subject<boolean>(),
      isMainnet$: of(true),
      networkMismatch$: of(false),
      expectedNetworkGroup: 'mainnet',
      network: 'mainnet',
      connectFakeWallet: jest.fn(),
      connectFromScan: jest.fn(() => of({ type: 'xpub' })),
    };
    http = { get: jest.fn() };

    TestBed.configureTestingModule({
      providers: [
        { provide: WalletService, useValue: walletService },
        { provide: Cat21Service, useValue: { pendingMints$: jest.fn(() => of([])) } },
        { provide: cat21Config, useValue: SDK_CONFIG },
        { provide: StateService, useValue: { network: '', conversions$: of(null), fiatCurrency$: of('USD') } },
        { provide: NgbModal, useValue: { open: jest.fn(), hasOpenModals: jest.fn(() => false) } },
        { provide: WalletHistoryService, useValue: { entries: () => [], findings: () => ({}) } },
        { provide: HttpClient, useValue: http },
        { provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn(), detectChanges: jest.fn() } },
        { provide: Router, useValue: { url: '/cat21-mint' } },
      ],
    });
    component = TestBed.runInInjectionContext(() => new WalletConnectComponent());
  });

  it('open() shows one dialog only: the static flag suppresses the second header instance', () => {
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false; // isolate
    const modal = TestBed.inject(NgbModal) as unknown as { open: jest.Mock };
    modal.open.mockReturnValue({ result: new Promise<void>(() => { /* pending: flag stays set */ }) });
    // First header instance reacting to requestWalletConnect(): opens + sets the flag.
    component.open();
    expect(modal.open).toHaveBeenCalledTimes(1);
    // Second header instance reacting to the same emission: flag set -> skips.
    component.open();
    expect(modal.open).toHaveBeenCalledTimes(1); // still 1, not 2 stacked dialogs
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false; // reset for other tests
  });

  it('startXpub opens the paste form; cancelXpub returns to the list', () => {
    component.xpubValue = 'leftover';
    component.startXpub();
    expect(component.xpubMode).toBe(true);
    expect(component.xpubValue).toBe('');

    component.xpubValue = 'xpub-typed';
    component.cancelXpub();
    expect(component.xpubMode).toBe(false);
    expect(component.xpubValue).toBe('');
  });

  it('scanXpub scans the pasted key with a probe and defaults to the auto-picked funding address', async () => {
    const scan = fakeScan();
    (scanWatchOnly as jest.Mock).mockResolvedValue(scan);
    component.xpubValue = '  zpub-key  ';

    component.scanXpub();
    await tick();

    expect(scanWatchOnly).toHaveBeenCalledWith(
      expect.objectContaining({ extendedPublicKey: 'zpub-key', network: 'mainnet', probe: expect.any(Function) }),
    );
    // The probe classifies coins under the app's own content-scan setting.
    expect(makeWatchOnlyProbe).toHaveBeenCalledWith(expect.objectContaining({ contentScan: SDK_CONFIG.contentScan }));
    expect(component.xpubScanResult).toBe(scan);
    // auto-picked payment (addr1) sits at scanned index 1
    expect(component.xpubPaymentIndex).toBe(1);
    expect(component.xpubConnecting).toBe(false);
  });

  it('confirmXpub connects via the SDK connectFromScan with the confirmed selection, honoring a payment override', () => {
    const scan = fakeScan();
    component.xpubScanResult = scan as never;
    // User overrides the funding address to scanned index 0 (addr0).
    component.xpubPaymentIndex = 0;
    const close = jest.spyOn(component, 'close').mockImplementation(() => undefined);

    component.confirmXpub();

    expect(walletService.connectFromScan).toHaveBeenCalledWith(
      scan,
      { ordinals: scan.ordinals, payment: scan.scanned[0].address },
    );
    expect(close).toHaveBeenCalled();
  });

  it('confirmXpub keeps the ordinals auto-pick while using the overridden payment address', () => {
    const scan = fakeScan();
    component.xpubScanResult = scan as never;
    component.xpubPaymentIndex = 1; // funding = addr1, ordinals stays addr0
    jest.spyOn(component, 'close').mockImplementation(() => undefined);

    component.confirmXpub();

    expect(walletService.connectFromScan).toHaveBeenCalledWith(
      scan,
      { ordinals: scan.ordinals, payment: scan.scanned[1].address },
    );
  });

  it('reveals the account-type selector when the SDK reports script-type-ambiguous', async () => {
    // The SDK throws WatchOnlyDeriveError with a stable `code`; the component
    // matches on code, not the human-readable message.
    (scanWatchOnly as jest.Mock).mockRejectedValue(
      Object.assign(new Error('this key prefix is ambiguous; pass scriptType'), { code: 'script-type-ambiguous' }),
    );
    component.xpubValue = 'xpub-plain';

    component.scanXpub();
    await tick();

    expect(component.xpubScriptTypeNeeded).toBe(true);
    expect(component.xpubError).toContain('account type');
    expect(component.xpubConnecting).toBe(false);
    expect(component.xpubScanResult).toBeNull();
  });

  it('surfaces any other scan error verbatim without asking for a script type', async () => {
    (scanWatchOnly as jest.Mock).mockRejectedValue(new Error('electrs unreachable'));
    component.xpubValue = 'zpub-key';

    component.scanXpub();
    await tick();

    expect(component.xpubScriptTypeNeeded).toBe(false);
    expect(component.xpubError).toBe('electrs unreachable');
  });

  it('editXpubKey returns from the review step to the paste form, keeping the key', () => {
    component.xpubValue = 'zpub-key';
    component.xpubScanResult = fakeScan() as never;
    component.xpubError = 'stale';

    component.editXpubKey();

    expect(component.xpubScanResult).toBeNull();
    expect(component.xpubError).toBeNull();
    expect(component.xpubValue).toBe('zpub-key');
  });

});

describe('WalletConnectComponent picker: platform + install-state detection', () => {

  let component: WalletConnectComponent;
  let getInstalledWallets: jest.Mock;
  let router: { url: string };

  beforeEach(() => {
    getInstalledWallets = jest.fn(() => ({ installedWallets: [], notInstalledWallets: [] }));
    router = { url: '/cat21-mint' };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: WalletService,
          useValue: {
            wallets$: of({ installedWallets: [], notInstalledWallets: [] }),
            connectedWallet$: of(null),
            walletConnectRequested$: new Subject<boolean>(),
            isMainnet$: of(true),
            networkMismatch$: of(false),
            expectedNetworkGroup: 'mainnet',
            network: 'mainnet',
            getInstalledWallets,
          },
        },
        { provide: Cat21Service, useValue: { pendingMints$: jest.fn(() => of([])) } },
        { provide: cat21Config, useValue: SDK_CONFIG },
        { provide: StateService, useValue: { network: '', conversions$: of(null), fiatCurrency$: of('USD') } },
        { provide: NgbModal, useValue: { open: jest.fn(), hasOpenModals: jest.fn(() => false) } },
        { provide: WalletHistoryService, useValue: { entries: () => [], findings: () => ({}) } },
        { provide: HttpClient, useValue: { get: jest.fn() } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn(), detectChanges: jest.fn() } },
        { provide: Router, useValue: router },
      ],
    });
    component = TestBed.runInInjectionContext(() => new WalletConnectComponent());

  });

  const viewNow = () => {
    let captured: ReturnType<typeof walletPickerView> | undefined;
    component.pickerView$.subscribe((v) => (captured = v)).unsubscribe();
    if (!captured) { throw new Error('pickerView$ did not emit synchronously'); }
    return captured;
  };
  const lastOptions = () => {
    const calls = (walletPickerView as jest.Mock).mock.calls;
    return calls[calls.length - 1][0];
  };
  /** Browse as a phone does, for one test. */
  const asPhone = () => jest.spyOn(window.navigator, 'userAgent', 'get')
    .mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');

  afterEach(() => jest.restoreAllMocks());

  // Rows, groups, the other-platform heading and the empty-state line belong to
  // the SDK's walletPickerView (tested there). Platform is the SDK's job too: it
  // reads the DEVICE from `win`, so the component passes `win` and never a
  // platform, and hands the SDK's view to the dialog verbatim.
  it('delegates the dialog to the SDK walletPickerView, passing win and never a platform', () => {
    router.url = '/cat21-mint';
    const view = viewNow();
    const opts = lastOptions();
    expect(opts.win).toBe(window);
    // The full address, so the SDK can build the wallet deep link back to this
    // page with its query string intact; the SDK encodes it, the component does
    // not. `router.url` (the bare path, set above) is only the SSR fallback.
    expect(opts.currentUrl).toBe(window.location.href);
    // No local platform detection: deriving it here (e.g. from a viewport
    // breakpoint) is exactly what b508ec9's detectWalletPlatform(win) replaces.
    expect(opts.platform).toBeUndefined();
    expect(view).toEqual((walletPickerView as jest.Mock).mock.results[(walletPickerView as jest.Mock).mock.results.length - 1].value);
  });

  it('scopes the picker to the route capability: /inscribe needs Inscription, everything else Cat21Mint', () => {
    router.url = '/inscribe';
    viewNow();
    expect(lastOptions().capability).toBe(WalletCapability.Inscription);

    router.url = '/cat21-mint';
    viewNow();
    expect(lastOptions().capability).toBe(WalletCapability.Cat21Mint);
  });

  it('splits the wallets into the ones usable here and the other platform\'s group, by reachableHere', () => {
    router.url = '/cat21-mint';
    const v = viewNow();
    expect(v.here.length).toBeGreaterThan(0);
    expect(v.here.every((r) => r.reachableHere)).toBe(true);
    expect(v.otherPlatform?.rows.length).toBeGreaterThan(0);
    expect(v.otherPlatform?.rows.every((r) => !r.reachableHere)).toBe(true);
    // No provider is injected in this browser.
    expect(v.noWalletLine).toBe('No wallet detected in this browser.');
  });

  it('heads the other platform\'s group by that platform: on desktop "on mobile", on a phone "on desktop"', () => {
    router.url = '/cat21-mint';
    expect(viewNow().otherPlatform?.heading).toBe('Also supported on mobile');
    expect(viewNow().otherPlatform?.rows.every((r) => r.action === 'use-on-mobile')).toBe(true);

    asPhone();
    expect(viewNow().otherPlatform?.heading).toBe('Also supported on desktop');
    expect(viewNow().otherPlatform?.rows.every((r) => r.action === 'use-on-desktop')).toBe(true);
  });

  it('never shows the other-platform heading without a wallet under it, on desktop or on a phone', () => {
    for (const url of ['/cat21-mint', '/inscribe']) {
      router.url = url;
      const desktop = viewNow();
      expect(desktop.otherPlatform === null || desktop.otherPlatform.rows.length > 0).toBe(true);
      asPhone();
      const phone = viewNow();
      expect(phone.otherPlatform === null || phone.otherPlatform.rows.length > 0).toBe(true);
      jest.restoreAllMocks();
    }
  });

});

describe('connectFailure', () => {

  it('quotes the wallet\'s own words when a WalletRequestError carries them', () => {
    const err = new WalletRequestError('xverse rpc -32000', { code: 4001, walletMessage: 'User rejected the request' });
    expect(connectFailure(err)).toBe('Connection failed: User rejected the request');
  });

  it('falls back to the plain message when walletMessage is null', () => {
    const err = new WalletRequestError('declined, no words', { code: 4001, walletMessage: null });
    expect(connectFailure(err)).toBe('Connection failed.');
  });

  it('falls back to the plain message when walletMessage is empty', () => {
    const err = new WalletRequestError('empty', { code: null, walletMessage: '' });
    expect(connectFailure(err)).toBe('Connection failed.');
  });

  it('never shows a bare Error.message (not a WalletRequestError)', () => {
    expect(connectFailure(new Error('TypeError: cannot read property foo of undefined'))).toBe('Connection failed.');
  });

  it('handles a non-Error rejection', () => {
    expect(connectFailure('some string')).toBe('Connection failed.');
    expect(connectFailure(undefined)).toBe('Connection failed.');
  });

});

describe('WalletConnectComponent connect flow (connectWallet)', () => {

  let walletService: {
    wallets$: unknown; connectedWallet$: unknown; walletConnectRequested$: Subject<boolean>;
    isMainnet$: unknown; networkMismatch$: unknown; expectedNetworkGroup: string; network: string;
    connectWallet: jest.Mock;
  };
  /** One controller per connect attempt, in call order. */
  let connects: Array<{ key: string; succeed: () => void; fail: (e: unknown) => void }>;
  /** What the SDK recorded as connected: pushed as a side effect of the stream,
   *  exactly as the real connectWallet() stores the approved wallet in a tap(). */
  let connectedWallets: string[];
  let modalRefs: Array<{ close: jest.Mock; dismiss: jest.Mock; result: Promise<void>; settle: () => void }>;
  let component: WalletConnectComponent;

  function makeModalRef() {
    let settle!: () => void;
    const result = new Promise<void>((r) => { settle = r; });
    // ngb resolves result on close and rejects on dismiss; the component wires
    // onClosed to both, so a single resolve drives either path here.
    const ref = { close: jest.fn(() => settle()), dismiss: jest.fn(() => settle()), result, settle };
    modalRefs.push(ref);
    return ref;
  }

  beforeEach(() => {
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false;
    connects = [];
    connectedWallets = [];
    modalRefs = [];
    walletService = {
      wallets$: of({ installedWallets: [], notInstalledWallets: [] }),
      connectedWallet$: of(null),
      walletConnectRequested$: new Subject<boolean>(),
      isMainnet$: of(true),
      networkMismatch$: of(false),
      expectedNetworkGroup: 'mainnet',
      network: 'mainnet',
      // Cold, like the SDK: nothing runs until the component subscribes, and the
      // "record the wallet" side effect runs only while the subscription is live
      // (gated on sub.closed). So an attempt the component UNSUBSCRIBED would
      // lose its success, which is the regression the attempt-numbering avoids.
      connectWallet: jest.fn((key: string) => new Observable<unknown>((sub) => {
        connects.push({
          key,
          succeed: () => {
            if (!sub.closed) { connectedWallets.push(key); }
            sub.next({ type: key });
            sub.complete();
          },
          fail: (e: unknown) => sub.error(e),
        });
      })),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: WalletService, useValue: walletService },
        { provide: Cat21Service, useValue: { pendingMints$: jest.fn(() => of([])) } },
        { provide: cat21Config, useValue: SDK_CONFIG },
        { provide: StateService, useValue: { network: '', conversions$: of(null), fiatCurrency$: of('USD') } },
        { provide: NgbModal, useValue: { open: jest.fn(() => makeModalRef()), hasOpenModals: jest.fn(() => false) } },
        { provide: WalletHistoryService, useValue: { entries: () => [], findings: () => ({}) } },
        { provide: HttpClient, useValue: { get: jest.fn() } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn(), detectChanges: jest.fn() } },
        { provide: Router, useValue: { url: '/cat21-mint' } },
      ],
    });
    component = TestBed.runInInjectionContext(() => new WalletConnectComponent());
    component.connectTemplateRef = {} as never; // modalService.open is mocked; the ref is ignored
  });

  afterEach(() => {
    (WalletConnectComponent as unknown as { connectModalOpen: boolean }).connectModalOpen = false;
  });

  const rejectWith = (words: string | null) => new WalletRequestError('raw', { code: 4001, walletMessage: words });

  it('a failed connect keeps the dialog open, shows the wallet\'s words, and re-enables the button', () => {
    component.open();
    component.connectWallet(KnownOrdinalWalletType.xverse);
    expect(component.connectButtonDisabled).toBe(true); // disabled while pending (not leather)

    connects[0].fail(rejectWith('User rejected the request'));

    expect(component.connectError).toBe('Connection failed: User rejected the request'); // shown via *ngIf="connectError"
    expect(component.connectButtonDisabled).toBe(false); // button goes again
    expect(modalRefs[0].close).not.toHaveBeenCalled(); // dialog stays open
  });

  it('a successful connect closes the dialog and records the wallet', () => {
    component.open();
    component.connectWallet(KnownOrdinalWalletType.xverse);

    connects[0].succeed();

    expect(modalRefs[0].close).toHaveBeenCalled();
    expect(connectedWallets).toContain('xverse');
    expect(component.connectError).toBeNull();
  });

  it('a new attempt clears the previous failure message before it resolves', () => {
    component.open();
    component.connectWallet(KnownOrdinalWalletType.xverse);
    connects[0].fail(rejectWith('declined'));
    expect(component.connectError).toBe('Connection failed: declined');

    component.connectWallet(KnownOrdinalWalletType.xverse); // retry
    expect(component.connectError).toBeNull(); // cleared immediately, before attempt 2 resolves
  });

  it('a late SUCCESS after the dialog is closed still connects', async () => {
    // The user closes the dialog while the request is still pending, then
    // approves in the wallet. The approval must stand (the SDK records it).
    component.open();
    component.connectWallet(KnownOrdinalWalletType.xverse);

    modalRefs[0].settle(); // close the dialog
    await tick(); // onClosed runs (bumps the attempt, does NOT unsubscribe)

    connects[0].succeed(); // the wallet approval arrives after the close

    expect(connectedWallets).toContain('xverse'); // connected, not thrown away
    expect(modalRefs[0].close).toHaveBeenCalled();
  });

  it('a late ERROR from a superseded attempt stays silent and does not re-enable', () => {
    component.open();
    component.connectWallet(KnownOrdinalWalletType.xverse); // attempt 1
    component.connectWallet(KnownOrdinalWalletType.xverse); // attempt 2 supersedes it
    expect(component.connectButtonDisabled).toBe(true);

    connects[0].fail(rejectWith('stale rejection')); // attempt 1 fails late

    expect(component.connectError).toBeNull(); // silent
    expect(component.connectButtonDisabled).toBe(true); // attempt 2 still pending, not re-enabled
  });

  it('a second Leather click still connects when the FIRST request is approved', () => {
    // Leather has no cancel event, so a user who sees nothing clicks again. The
    // first approval must still connect, not be discarded by the second click.
    component.open();
    component.connectWallet(KnownOrdinalWalletType.leather); // attempt 1
    component.connectWallet(KnownOrdinalWalletType.leather); // attempt 2 (second click)

    connects[0].succeed(); // the user approves the FIRST request in the wallet

    expect(connectedWallets).toContain('leather');
    expect(modalRefs[0].close).toHaveBeenCalled();
  });

});
