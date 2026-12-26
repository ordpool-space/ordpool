import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, TemplateRef, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { NgbModal, NgbModalRef, NgbPopover } from '@ng-bootstrap/ng-bootstrap';
import { from, map, of, Subscription, switchMap } from 'rxjs';

import { Cat21Service, entryBelongsTo, historyEntryTxid, PENDING_MINTS_INCOMPLETE_SENTENCE } from 'ordpool-sdk';
import { WalletService } from 'ordpool-sdk';
import {
  KnownOrdinalWallets,
  KnownOrdinalWalletType,
  WalletInfo,
  WalletRequestError,
} from 'ordpool-sdk';
import {
  WalletCapability,
  WalletPickerOptions,
  WatchOnlyScanResult,
  WatchOnlyScriptType,
  makeWatchOnlyProbe,
  scanWatchOnly,
  walletPickerView,
} from 'ordpool-sdk';
import {
  CONNECT_BUTTON_ACCESSIBLE_NAME,
  CONNECT_BUTTON_LABEL,
  CONNECT_PANEL_HEADING,
} from 'ordpool-sdk';

import { environment } from '../../../../environments/environment';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '@app/services/state.service';
import { moneyOf } from '../calm-form';
import { fiatRate$ } from '../fiat-available';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';

/**
 * The message shown when a wallet connection fails. The wallet's own words come
 * from a WalletRequestError's `walletMessage` (what the wallet itself said,
 * never a bare code and never JSON); any other error, or a null walletMessage,
 * yields the plain "Connection failed." The raw `Error.message` is never shown
 * to the user: it is for logs and `describeTxFailure`, not a connect dialog.
 */
export function connectFailure(err: unknown): string {
  const words = err instanceof WalletRequestError ? err.walletMessage : null;
  return words ? `Connection failed: ${words}` : 'Connection failed.';
}

@Component({
  selector: 'app-wallet-connect',
  templateUrl: './wallet-connect.component.html',
  styleUrls: ['./wallet-connect.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class WalletConnectComponent implements OnDestroy {

  // just for debugging
  showFakeWallet = false;

  connectButtonDisabled = false;

  // Round 5 (connect-button-round5.md): the button's visible label, its
  // accessible name, and the panel heading are shared family strings from the
  // SDK, so they cannot drift across cat21.space / cubes / ordpool. The visible
  // label is the bare verb ("Connect") because the wallet icon beside it carries
  // the noun; the accessible name is the full "Connect a wallet" (a screen
  // reader gets no icon), and the two must stay DISTINCT.
  readonly connectButtonLabel = CONNECT_BUTTON_LABEL;
  readonly connectButtonAccessibleName = CONNECT_BUTTON_ACCESSIBLE_NAME;
  readonly connectPanelHeading = CONNECT_PANEL_HEADING;

  modalService = inject(NgbModal);
  walletService = inject(WalletService);
  cat21Service = inject(Cat21Service);
  /** The SDK config, for the content-scan setting the watch-only probe classifies coins with. */
  private readonly sdkConfig = inject(cat21Config);
  private readonly history = inject(WalletHistoryService);
  private cd = inject(ChangeDetectorRef);
  readonly fiatRate$ = fiatRate$(inject(StateService));
  /** An address balance in sats with the fiat half in parentheses. */
  readonly money = moneyOf;
  private router = inject(Router);

  // Watch-only (xpub) connect flow, shown in place of the wallet list when
  // the user picks the watch-only row.
  xpubMode = false;
  xpubValue = '';
  /** Undefined until the SDK reports the pasted key is script-type-ambiguous. */
  xpubScriptType: WatchOnlyScriptType | undefined;
  xpubScriptTypeNeeded = false;
  xpubConnecting = false;
  xpubError: string | null = null;

  // Shown in the connect dialog when connecting a wallet fails, so a failure is
  // never a silently closing modal. Worded by connectFailure(); reset on open().
  connectError: string | null = null;

  /** Numbers each connect attempt. A late result from a superseded attempt (a
   *  new click, or a reopened dialog) must not clobber the dialog, so an old
   *  attempt's ERROR is ignored. Its SUCCESS still counts: the SDK records the
   *  connected wallet as a side effect of the connectWallet() stream, and the
   *  user did approve in the wallet, so the connection must stand even if the
   *  dialog was closed or a second attempt started. We therefore never
   *  unsubscribe a connect attempt. */
  private connectAttempt = 0;

  // Scan-review step (shared UX doc: "show which address was auto-picked and
  // let the user override"). The paste form scans the account key, then this
  // holds the derived receive window + the SDK's auto-picks so the user can
  // confirm (or override) which address funds the mint before connecting.
  xpubScanResult: WatchOnlyScanResult | null = null;
  /** Index into {@link WatchOnlyScanResult.scanned} for the chosen funding (payment) address. */
  xpubPaymentIndex = 0;
  /** In-flight scan; torn down by resetXpub() on flow reset, on modal close or
   *  dismiss (open() wires modalRef.result), and on component destroy. */
  private scanSub?: Subscription;
  /** Aborts the in-flight probe fetches when the scan is torn down. */
  private scanAbort?: AbortController;

  /**
   * The capability the current page needs a wallet for. The connect modal is
   * GLOBAL (opened from the header and from any page via
   * `requestWalletConnect()`), so the action is derived from the route:
   * `/inscribe` needs Inscription, everything else (the mint page + the header
   * CTA) defaults to Cat21Mint. `walletPickerView` scopes the picker to wallets
   * that can do THAT action on this platform, so an incapable wallet never
   * shows up and the login screen can stay silent about capability
   * (wallet-ux-round2.md §7.2/§7.3).
   */
  private get pageAction(): WalletCapability {
    return this.router.url.includes('/inscribe')
      ? WalletCapability.Inscription
      : WalletCapability.Cat21Mint;
  }

  // wallets$ is only the re-emit trigger so the dialog refreshes when a
  // provider appears or disappears. The groups, the other-platform heading and
  // the "No wallet detected" line all come from the SDK's walletPickerView, so
  // every site shows the same dialog.
  pickerView$ = this.walletService.wallets$.pipe(
    map(() => walletPickerView(this.pickerOptions())),
  );

  connectedWallet$ = this.walletService.connectedWallet$;
  walletConnectRequested$ = this.walletService.walletConnectRequested$;
  isMainnet$ = this.walletService.isMainnet$;
  // HACK -- Ordpool: connected wallet's network mismatch + expected group.
  // Drives the wrong-network red banner in the popover. Backed by the
  // SDK's getAddressNetwork / isAddressCompatibleWithNetwork helpers.
  networkMismatch$ = this.walletService.networkMismatch$;
  expectedNetworkGroup = this.walletService.expectedNetworkGroup;

  // Live feed of CAT-21 mints in the mempool addressed to the connected
  // wallet. Cross-device aware (a mint started from phone surfaces here on
  // the next 30s poll) and shows only what's actually pending; once mined,
  // the tx drops out of the mempool feed and the user finds it on cat21.space.
  //
  // The switchMap stops the previous polling chain whenever the wallet changes
  // and starts a fresh one for the new addresses, so a disconnect + reconnect
  // with a different wallet does not keep polling the old one.
  pendingCats$ = this.connectedWallet$.pipe(
    switchMap(w => w
      ? this.cat21Service.pendingMints$([w.ordinalsAddress, w.paymentAddress])
      : of(null)
    )
  );

  /** Said while a reading of the waiting mints is not complete. */
  readonly pendingIncomplete = PENDING_MINTS_INCOMPLETE_SENTENCE;

  /**
   * This browser sent a mint for this wallet that is not in a block as far as
   * anyone knows. The feed shows a mint only with its next answer, so an empty
   * answer beside such a mint does not mean that nothing waits.
   */
  ownMintWaits(wallet: WalletInfo): boolean {
    return this.history.entries().some((entry) => {
      if (entry.kind !== 'cat-mint' || !entryBelongsTo(entry, wallet)) { return false; }
      const finding = this.history.findings()[historyEntryTxid(entry)] ?? 'unavailable';
      return finding === 'waiting' || (finding === 'unavailable' && entry.status === 'pending');
    });
  }

  knownOrdinalWallets = KnownOrdinalWallets;

  @ViewChild('connect') connectTemplateRef: TemplateRef<any>;
  modalRef: NgbModalRef | undefined;

  /** True while a wallet-connect dialog is open, across all instances, so the
   *  second header instance suppresses its duplicate (see open()). */
  private static connectModalOpen = false;

  constructor() {
    // takeUntilDestroyed (constructor injection context): this component is the
    // header's persistent <app-wallet-connect>, so the subscription to the root
    // service outlives nothing in practice, but tearing it down on destroy keeps
    // the teardown contract honest.
    this.walletConnectRequested$.pipe(takeUntilDestroyed()).subscribe(() => this.open());
  }

  ngOnDestroy(): void {
    // Abort any in-flight watch-only scan (scanAbort) and drop its subscription
    // if the component is torn down mid-scan. A connect attempt is deliberately
    // not torn down (see connectAttempt): the SDK must still record a late
    // approval.
    this.resetXpub();
  }

  /**
   * The options of the SDK's walletPickerView: it owns provider
   * detection, platform detection (read from `win`, not the viewport, so
   * resizing a desktop window never changes the list), the button action +
   * label (so labels cannot drift from the other sites), and the watch-only
   * row. Every SDK-supported wallet comes back; one unreachable on this DEVICE
   * carries `reachableHere: false` and a discovery action ('use-on-desktop' /
   * 'use-on-mobile') so the picker shows what the person holds instead of
   * hiding it. Rows are pre-sorted (usable first, unreachable last). Scoped to
   * the page's action so an incapable wallet never appears, which is what
   * makes silence at login safe (wallet-ux-round2.md §7.2/§7.3).
   */
  private pickerOptions(): WalletPickerOptions {
    return {
      win: typeof window !== 'undefined' ? window : undefined,
      capability: this.pageAction,
      currentUrl: typeof window !== 'undefined' ? window.location.href : this.router.url,
    };
  }

  open(): void {
    // Two <app-wallet-connect> live in the header (the nav and the search bar),
    // and both subscribe to the shared requestWalletConnect(), so a programmatic
    // connect request fires open() on each. Without a guard two identical
    // connect dialogs stack, and any getByTestId('wallet-connect-<x>') then
    // matches twice. A static wallet-connect-specific flag suppresses the
    // second, scoped to THIS dialog: an unrelated open modal (e.g. the PSBT
    // export prompt) must not block a legitimate connect, which an app-global
    // hasOpenModals() check would.
    if (WalletConnectComponent.connectModalOpen) { return; }
    WalletConnectComponent.connectModalOpen = true;
    this.connectButtonDisabled = false;
    this.connectError = null;
    // Invalidate any attempt still in flight from a previous dialog, so its
    // late ERROR stays silent in this fresh one. A late SUCCESS still connects.
    this.connectAttempt++;
    this.resetXpub();

    this.modalRef = this.modalService.open(this.connectTemplateRef, {
      ariaLabelledBy: 'modal-basic-title',
      centered: true
    });
    // On BOTH modal outcomes: clear the open flag (so a later connect works) and
    // tear down any in-flight watch-only scan. result resolves on close, rejects
    // on dismiss (X button, ESC, backdrop click); without this a scan started
    // then dismissed leaves scanAbort un-aborted.
    const onClosed = () => {
      WalletConnectComponent.connectModalOpen = false;
      // Invalidate the in-flight attempt so a late ERROR after the dialog closed
      // stays silent. A late SUCCESS still connects (connectAttempt): the SDK
      // records the wallet the user approved even though the dialog is gone.
      this.connectAttempt++;
      this.resetXpub();
    };
    this.modalRef.result.then(onClosed, onClosed);
  }

  private resetXpub(): void {
    this.scanSub?.unsubscribe();
    this.scanSub = undefined;
    this.scanAbort?.abort();
    this.scanAbort = undefined;
    this.xpubMode = false;
    this.xpubValue = '';
    this.xpubScriptType = undefined;
    this.xpubScriptTypeNeeded = false;
    this.xpubConnecting = false;
    this.xpubError = null;
    this.xpubScanResult = null;
    this.xpubPaymentIndex = 0;
  }

  /** Switch the modal body to the watch-only paste form. */
  startXpub(): void {
    this.resetXpub();
    this.xpubMode = true;
  }

  /** Back to the wallet list. */
  cancelXpub(): void {
    this.resetXpub();
  }

  /** From the scan-review step back to the paste form (keeps the pasted key). */
  editXpubKey(): void {
    this.xpubScanResult = null;
    this.xpubError = null;
  }

  /**
   * Scan a pasted account extended public key. The SDK derives the receive
   * window and probes each address (via our electrs UTXO endpoint) to
   * auto-pick the ordinals + payment identities. The result is held in
   * {@link xpubScanResult} so {@link confirmXpub} can show the picks and let
   * the user override which address funds the mint before connecting.
   *
   * A plain xpub/tpub is script-type-ambiguous: the SDK throws, and we reveal
   * the account-type selector for a second attempt.
   */
  scanXpub(): void {
    const key = this.xpubValue.trim();
    if (!key || this.xpubConnecting) {
      return;
    }
    this.xpubConnecting = true;
    this.xpubError = null;
    this.xpubScanResult = null;

    // One authoritative ordinals-safe probe (SDK): funded/fundedSats count only
    // UTXOs proven clean (no inscription, rune, cat, or rare sat) and hasCat
    // comes from the cat index, so the ordinals auto-pick finds a cat at any
    // receive index (the Genesis Cat is not at index 0). No size heuristics.
    this.scanAbort = new AbortController();
    const probe = makeWatchOnlyProbe({
      esploraApiUrl: `${environment.apiBaseUrl}/api`,
      ordApiUrl: environment.ordBaseUrls[0],
      cat21OrdApiUrl: environment.cat21OrdBaseUrl,
      contentScan: this.sdkConfig.contentScan,
      signal: this.scanAbort.signal,
    });

    this.scanSub = from(scanWatchOnly({
      extendedPublicKey: key,
      network: this.walletService.network,
      scriptType: this.xpubScriptType,
      probe,
    })).subscribe({
      next: (scan) => {
        this.xpubConnecting = false;
        this.xpubScanResult = scan;
        // Default the funding pick to the SDK's auto-picked payment address;
        // the user can change it in the review step.
        const picked = scan.scanned.findIndex((s) => s.address.address === scan.payment.address);
        this.xpubPaymentIndex = picked >= 0 ? picked : 0;
        this.cd.markForCheck();
      },
      error: (err: unknown) => {
        this.xpubConnecting = false;
        // Match the SDK's stable WatchOnlyDeriveError.code, not the
        // human-readable message (which is free to change). A plain string
        // field is cross-realm safe, unlike instanceof.
        const code = (err as { code?: string })?.code;
        if (code === 'script-type-ambiguous') {
          this.xpubScriptTypeNeeded = true;
          this.xpubError = 'This key could be a Taproot or a legacy account. '
            + 'Pick the account type below (Taproot is recommended for cats), then scan again.';
        } else {
          this.xpubError = err instanceof Error ? err.message : String(err);
        }
        this.cd.markForCheck();
      },
    });
  }

  /**
   * Connect the watch-only wallet with the confirmed / overridden selection.
   * The ordinals identity stays the SDK's auto-pick (the cat-bearing address);
   * the payment identity is whichever scanned address the user confirmed as the
   * mint's funding source. The SDK's `connectFromScan` assembles the WalletInfo
   * and emits it on `connectedWallet$` (guarding that both addresses are in the
   * scan, so a watch-only identity is never an on-chain-lookup value), so every
   * mint flow runs unchanged and signs through the export/paste bridge.
   */
  confirmXpub(): void {
    const scan = this.xpubScanResult;
    if (!scan) {
      return;
    }
    const payment = scan.scanned[this.xpubPaymentIndex]?.address ?? scan.payment;
    this.walletService.connectFromScan(scan, { ordinals: scan.ordinals, payment }).subscribe({
      next: () => this.close(),
      error: (err: unknown) => {
        this.xpubError = err instanceof Error ? err.message : String(err);
        this.cd.markForCheck();
      },
    });
  }

  close(): void {
    this.modalRef?.close();
    this.connectButtonDisabled = false;
  }

  disconnect(popover: NgbPopover): void {

    // Close the popover
    popover.close();

    this.walletService.disconnectWallet();
  }

  connectWallet(key: KnownOrdinalWalletType): void {

    // Unisat docs:
    // https://docs.unisat.io/dev/unisat-developer-service/unisat-wallet
    // 1. You should only initiate a connection request in response to direct user action, such as clicking a button.
    // 2. You should always disable the 'connect' button while the connection request is pending.
    // 3. You should never initiate a connection request on page load.

    if (key !== KnownOrdinalWalletType.leather) { // leather has no cancel event
      this.connectButtonDisabled = true;
    }
    this.connectError = null;

    // Number this attempt. We never unsubscribe: a late SUCCESS must still
    // connect, because the SDK stores the approved wallet as a side effect of
    // this stream (so closing the dialog or clicking a second time, e.g. two
    // Leather clicks, does not throw away an approval the user then gives). A
    // late ERROR from a superseded attempt, by contrast, is ignored so it
    // cannot overwrite a newer attempt or a reopened dialog.
    const attempt = ++this.connectAttempt;
    this.walletService.connectWallet(key).subscribe({
      next: () => this.close(),
      error: (err) => {
        if (attempt !== this.connectAttempt) { return; } // superseded, stay silent
        // Surface the failure in the dialog instead of closing it silently: the
        // user stays in the picker, sees why, and can try another wallet.
        this.connectError = connectFailure(err);
        this.connectButtonDisabled = false;
        this.cd.markForCheck();
      }
    });
  }

  connectFakeWallet(): void {

    const walletInfo: WalletInfo = {
      type: KnownOrdinalWalletType.xverse,
      ordinalsAddress: 'bc1p64fa7mjsvlfcutnfapwhxyuvchxgk22l4at7xsh4z02tuuqwaj5syt6x2e',
      ordinalsPublicKey: '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37',
      paymentAddress: '3Ec1WB9ihWTxAfZSpGmQpNq4pr4goi3KgP',
      paymentPublicKey: '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b',
      signingSupported: true,
    };

    this.walletService.connectFakeWallet(walletInfo);
    this.close();
  }
}
