import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, DestroyRef, effect, inject, OnInit, signal } from '@angular/core';
import { backoffTicks } from '@app/shared/ordpool-backoff';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { BehaviorSubject, catchError, combineLatest, filter, firstValueFrom, map, of, shareReplay, take, tap } from 'rxjs';

import { AssetConsent, AUTO_SCAN_MAX_VALUE_SAT, BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, CandidateFeeRow, Cat21ApiService, Cat21MintOrchestrator, Cat21Service, CoinSentenceParts, ExpertRequiredCause, KnownOrdinalWallets, MintSnapshot, UtxoSimulationView, TxnOutput, UtxoAssetDetail, UtxoContentScanner, UtxoScanBucket, UtxoScanState, UtxoSimulationRow, WalletInfo, WalletService, bucketOf, calculateRecommendedFundingSats, expertRequiredCause, isFundingSelectionChangedError, outpointKey, singleAddressCaveat, usesSingleAddress, COIN_LIST_ARIA_LABEL, CoinCardView, formatSatAmount, formatSats, isSatAmount, shortenIdentifier, shortenOutpoint, FundingNoticePick, FundingNoticeView, expertRequiredListDetails, LEDGER_LABELS, COST_LINE_LABELS, parseFeeRateInput, feeRateInputError, FEE_RATE_INPUT_MAX_SAT_PER_VBYTE, isConsentRefusalCode, sentenceWithFiat, LandingRefusal, ToldSentence, historyEntryTxid, isSurelyUnsent, KnownOrdinalWalletType, signedTxOf, awaitsClick, failureOutlivesWallet } from 'ordpool-sdk';
import { FiatRate, fiatRate$ } from '../fiat-available';
import { shownFeeRate } from '../shown-fee-rate';
import { CopyText } from '../copy-text';
import { FeeSeed } from '../fee-seed';
import { CoinListState, coinCardOf, coinLineTestId, amountPieces, droppedLineOf, fiatOf, moneyOf, landingMarkOf, noticeFor, splitCaveat, trackAssetLine, trackCoin } from '../calm-form';
import { bitcoinNetwork, cat21Config, fundingContentScan } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '../../../services/state.service';
import { SeoService } from '../../../services/seo.service';
import { PsbtExportPromptService } from '../psbt-export-prompt/psbt-export-prompt.service';
import { OpenSendsService } from '../open-sends/open-sends.service';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { RuneEtchingResolverService } from '../rune-etching-resolver.service';

export interface ViableSimulation {
  /** The mint simulation for this coin; null when the coin can't fund the mint
   *  at the current fee rate (`available === false`). */
  simulation: UtxoSimulationView | null;
  paymentOutput: TxnOutput;
  scan: UtxoScanState;
  bucket: UtxoScanBucket;
  /** Whether this coin can fund the mint at the current fee rate. A false row is
   *  rendered "can't fund at this rate", dimmed and unpickable (FAMILY_UX): it
   *  names the RATE as the variable so a user lowering the rate can predict the
   *  row flipping. The picker no longer hides these, hiding them read as coins
   *  gone missing rather than coins too small. */
  available: boolean;
}

/** How often to re-read the funding set while WAITING for funds (status
 *  `insufficient`). Off once a covering coin appears, so a funded page never
 *  polls. 15s balances "the CTA lights up soon after my deposit confirms"
 *  against per-tab electrs cost. */
/** Funding refresh while nothing covers: waits from 15 s growing to 2 min, 60 polls over 58 to 116 minutes (half of each wait random), then the page waits for the visitor. */
const FUNDING_REFRESH_POLLS = { maxAttempts: 60, baseMs: 15_000, maxMs: 120_000 };

/* jscpd:ignore-start -- deliberately parallel money-path page: ordpool.space's cat21-mint
   and inscribe-mint mirror each other's wallet-connect, funding-picker and signing glue
   (the family money-path pattern; the setWallet-reemission rule notes ordpool keeps its own
   page dedupe). Marked, not merged, so each flow stays independently auditable. */
@Component({
  selector: 'app-cat21-mint',
  templateUrl: './cat21-mint.component.html',
  styleUrls: ['./cat21-mint.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class Cat21MintComponent implements OnInit {

  walletService = inject(WalletService);
  cat21ApiService = inject(Cat21ApiService);
  private cat21 = inject(Cat21Service);
  private scanner = inject(UtxoContentScanner);
  /** The orchestrator's `ContentScanPort`: the same scanner instance in the app (see `fundingContentScan`). */
  private fundingScan = inject(fundingContentScan);
  private config = inject(cat21Config);
  private network = inject(bitcoinNetwork);
  private psbtExportPrompt = inject(PsbtExportPromptService);
  private history = inject(WalletHistoryService);
  private openSends = inject(OpenSendsService);
  private runeResolver = inject(RuneEtchingResolverService);
  cd = inject(ChangeDetectorRef);
  seoService = inject(SeoService);
  private destroyRef = inject(DestroyRef);

  /**
   * The framework-agnostic mint orchestrator (a plain SDK class, constructed
   * here, not an Angular `@Injectable`). The staying Angular/SDK services are
   * wired in as its ports:
   *   - `getUtxos`  → `Cat21Service` (electrs payment-address UTXOs)
   *   - `scan`      → `fundingContentScan`, the root `UtxoContentScanner` (fail-closed `ContentScanPort`; shares the UI's per-row scan cache so each coin hits ord/cat21-ord once)
   *   - `broadcast` → `Cat21Service.postTransaction`
   * Signing is wired internally by the orchestrator from the connected wallet's
   * type; the consumer only supplies these IO ports + drives it via `setWallet`
   * / `setFeeRate` / `setSelectedUtxo` / `mint`.
   */
  private orchestrator = new Cat21MintOrchestrator({
    openSends: this.openSends.sends,
    getUtxos: (addr) => firstValueFrom(this.cat21.getUtxos(addr)),
    scan: this.fundingScan,
    // What already sits on the funding coin's first sat, where the new cat
    // lands, from the same scanner the funding scan uses.
    catUtxoContent: this.scanner,
    broadcast: (hex) => {
      this.attempt.txid = signedTxOf(hex)?.txid ?? null;
      return firstValueFrom(this.cat21.postTransaction(hex));
    },
    // Our node: a mint whose coin is already spent may be out itself.
    txStatus: this.history.node.txStatus,
    // The signed mint is stored here before it is sent.
    history: this.history.stores,
    network: this.network,
    // Derive the wallet topology from the connected wallet. A coin whose scan
    // NAMED its assets then produces a NOTICE on a separate-payment-address
    // wallet and a blocking WARNING on a one-address wallet; a coin whose
    // assets are unnamed or whose scan failed blocks on every topology. Same
    // 'derive' the other SDK consumers pass; omitting it keeps the
    // always-block default.
    fundingTopology: 'derive',
  });

  /** Orchestrator snapshot bridged to a signal; every state change re-renders. */
  private snap = signal<MintSnapshot>(this.orchestrator.getSnapshot());

  // The snapshot's simulation rows bridged to a hot BehaviorSubject so
  // paymentOutputs$ can combineLatest them with the scanner's states$ (both
  // synchronous, emit-on-subscribe). Fed from the same subscribe binding below.
  private simulationsSubject = new BehaviorSubject<UtxoSimulationRow[]>(this.orchestrator.getSnapshot().simulations);

  constructor() {
    // One-line binding: the orchestrator owns all mint state; we mirror its
    // snapshot into a signal + the simulations subject, and mark the OnPush view
    // for check on every change (wallet UTXOs resolving, scans completing, mint
    // transitions).
    const unsubscribe = this.orchestrator.subscribe((s) => {
      this.snap.set(s);
      // Only re-push when the simulation rows actually change (a new array from a
      // real recompute). The orchestrator also emits on selectedUtxo / feeRate /
      // state changes with the SAME simulations array; re-pushing those would
      // re-run paymentOutputs$'s tap, which calls setSelectedUtxo, which emits
      // again: a feedback loop. Reference compare cuts it.
      if (s.simulations !== this.simulationsSubject.value) {
        this.simulationsSubject.next(s.simulations);
      }
      this.cd.markForCheck();
    });
    this.destroyRef.onDestroy(unsubscribe);
    effect(() => this.openSends.toldByForm.set({ sentence: this.mintCat21Error(), boxed: null }));
    this.destroyRef.onDestroy(() => this.openSends.toldByForm.set(null));

    // Re-read the funding set while the page is WAITING for funds, so the CTA
    // enables when they arrive without a manual reload. The orchestrator reads
    // its UTXO set once, on connect: a page connected while a funding tx is
    // still unconfirmed would otherwise sit disabled forever, and no fee change
    // fixes it because the fee rate is not what is missing. Bounded on purpose:
    // it only hits electrs while the status is `insufficient` (nothing covers
    // yet) and goes quiet the moment a covering coin appears. refreshUtxos is a
    // no-op with no wallet and preserves the fee rate + expert pick (it re-runs
    // setWallet with the SAME wallet, so the wallet-changed reset never fires).
    backoffTicks(FUNDING_REFRESH_POLLS).pipe(
      filter(() => this.fundingStatus() === 'insufficient'),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => { void this.orchestrator.refreshUtxos(); });
  }

  /** Asset-detail link bases sourced from cat21Config so dev / regtest / prod stay aligned with the scanner's own endpoints. */
  readonly ordReviewBase = this.config.ordApiUrl;
  readonly cat21OrdReviewBase = this.config.cat21OrdApiUrl;

  /** Auto-scan threshold echoed into the template for the "Scan anyway" hint. */
  readonly autoScanThreshold = AUTO_SCAN_MAX_VALUE_SAT;

  // ordpool's framework StateService streams recommended fees via the
  // websocket the mempool UI already runs, so the fee seed + tier buttons
  // stay on that live source (matches the rest of ordpool's freshness).
  recommendedFees$ = inject(StateService).recommendedFees$;
  /** The live fiat rate, or null; without one the form shows sats alone. */
  readonly fiatRate$ = fiatRate$(inject(StateService));
  connectedWallet$ = this.walletService.connectedWallet$;

  // Indexer status + latest cats for the hero panel + thumbnail grid.
  mintStatus$ = this.cat21ApiService.getStatus().pipe(catchError(() => of(null)));
  latestCatNumbers$ = this.cat21ApiService.getLatestCatNumbers(12).pipe(
    map((r) => r.catNumbers),
    catchError(() => of([] as number[])),
  );
  catImageUrl = (n: number) => this.cat21ApiService.getCatImageUrl(n);

  // Viable UTXO list: the orchestrator's snapshot carries ALL simulation rows
  // including insufficient ones. Every covering coin is a row, sorted
  // largest-first: the recommendation is ord's best fit (the SMALLEST covering
  // coin), and the picker must show it and let the reader pick any coin they
  // could spend.
  //
  // The snapshot's `simulations` is a signal read, bridged to an observable so
  // it can combineLatest with the scanner's `states$`: the row's `bucket` field
  // updates whenever either source changes; otherwise a user who funds their
  // wallet, opens the mint page, and clicks Mint without touching the fee-rate
  // input never sees the red `⚠ asset found` badge. `scanner.states$` is a
  // BehaviorSubject, so its initial empty-Map value emits immediately on
  // subscribe and the combineLatest pair fires as soon as the snapshot produces
  // its first simulation list.
  paymentOutputs$ = combineLatest([
    this.simulationsSubject,
    this.scanner.states$,
  ]).pipe(
    map(([rows, scanMap]): ViableSimulation[] => {
      // Show coins, tagging whether each can fund the mint at the current rate
      // rather than hiding the ones that can't (FAMILY_UX show-the-row). Every
      // covering coin leads; a SHORT tail of the largest not-yet-covering coins
      // (up to 3) trails as dimmed "can't fund at this rate" rows, enough to show
      // the fee rate is the lever without turning a wallet of dust into a wall.
      // All covering coins outvalue every unavailable one, so this stays globally
      // value-sorted.
      const isAvailable = (r: UtxoSimulationRow) => !r.insufficient && r.simulation !== null;
      const sorted = [...rows].sort((a, b) => b.utxo.value - a.utxo.value);
      const shown = [
        ...sorted.filter(isAvailable),
        ...sorted.filter((r) => !isAvailable(r)).slice(0, 3),
      ];
      return shown.map((r): ViableSimulation => {
        const outpoint = `${r.utxo.txid}:${r.utxo.vout}`;
        const scan = scanMap.get(outpoint) ?? { kind: 'not-scanned' };
        return { simulation: r.simulation, paymentOutput: r.utxo, scan, bucket: bucketOf(scan), available: isAvailable(r) };
      });
    }),
    tap((rows) => {
      // Eager-scan small UTXOs, but only the ones the user could actually pick
      // (available): an unavailable coin can't be spent, so scanning it for asset
      // safety is wasted ord traffic. The scanner dedupes by outpoint so repeat
      // triggers from re-emissions are free.
      this.scanner.autoScan(rows.filter((r) => r.available).map((r) => ({
        txid: r.paymentOutput.txid,
        vout: r.paymentOutput.vout,
        value: r.paymentOutput.value,
      })));

      // Kick off rune-etching resolution here, on a scan/simulation change,
      // not from the template. Doing it in the render getter re-fires the
      // lookup every change-detection pass for a rune that resolves to null
      // (a reserved rune's all-zero etching, e.g. UNCOMMON•GOODS, which never
      // caches), hammering our ord. The resolver dedupes by name.
      for (const r of rows) {
        if (r.scan.kind === 'scanned-with-assets' && r.scan.content.runes) {
          for (const name of Object.keys(r.scan.content.runes)) {
            this.runeResolver.ensureResolved(name, this.ordReviewBase);
          }
        }
      }

      // The rows the picker shows, for the picked-row lookup. Whether the pick
      // still funds the mint is the SDK's answer (droppedSelection), never a
      // re-check of these rows: the pick reaches the orchestrator once, from
      // selectPaymentOutput, and its recompute decides.
      this.shownRows = rows;
      this.cd.markForCheck();
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** The picker rows of the last emission. */
  private shownRows: ViableSimulation[] = [];

  /**
   * The outpoint of the coin the user picked, while the SDK still spends it.
   * `selectedUtxo` records what was asked for; `droppedSelection` says the SDK
   * replaced it (the coin is gone, or no longer covers at this rate). Null
   * without a pick and after a drop, so "you picked this coin" never stays on
   * a coin the mint will not spend.
   */
  private pickedOutpoint = computed(() => {
    const s = this.snap();
    return s.selectedUtxo && s.droppedSelection === null ? outpointKey(s.selectedUtxo) : null;
  });

  /**
   * The picker row of the user's pick while the SDK still spends it, else
   * undefined, and the orchestrator's safe auto-recommendation funds the mint.
   */
  get selectedPaymentOutput(): ViableSimulation | undefined {
    const picked = this.pickedOutpoint();
    return picked === null ? undefined : this.shownRows.find((r) => outpointKey(r.paymentOutput) === picked);
  }

  /**
   * The user's pick the SDK replaced, with the reason (`gone`: no longer in
   * the wallet; `below-requirement`: no longer covers at this rate), or null.
   * Rendered beside {@link resolvedFundingCoin}, so the user sees which coin
   * they chose, why it no longer funds the mint and which coin will.
   */
  /**
   * The price before a wallet connects: the snapshot's `preConnectEstimate`,
   * the SDK's estimate at the fee rate. Null once a wallet is set, where the
   * cost line shows the price of the wallet's own coin.
   */
  readonly preConnectEstimate = computed(() => this.snap().preConnectEstimate);
  readonly droppedSelection = computed(() => this.snap().droppedSelection);

  /** The coin the mint WILL spend (the SDK's `resolvedFundingUtxo`), or null. */
  readonly resolvedFundingCoin = computed(() => this.snap().resolvedFundingUtxo);

  /**
   * The fee rate the funding verdict was computed at. An empty or non-numeric
   * fee field never reaches the orchestrator, so the verdict on screen stays the
   * one at the last valid rate, and a message about it names THAT rate.
   */
  readonly verdictFeeRate = computed(() => this.snap().feeRate);

  /** Current funding status from the snapshot (raw mirror): `auto` (clean covers),
   *  `asset-notice` (a coin with NAMED assets covers, separate-address wallet),
   *  `expert-required` (blocked: named assets on a one-address wallet, or assets
   *  the scan could not name, or a failed scan, on any wallet; the cause is
   *  {@link expertRequiredCause}), `insufficient`, `scanning`. The CTA and the
   *  notices derive from {@link fundingCta}, never from this directly, so the
   *  button state and the message can't disagree. */
  readonly fundingStatus = computed(() => this.snap().fundingRecommendation.status);

  /**
   * The assets on the funding coin the mint WILL spend, or undefined when it is
   * clean. Read off the SDK's `resolvedFundingUtxo`, which carries its scan
   * bucket and named assets, so an explicit pick shows its own assets and never
   * the recommended coin's.
   */
  private resolvedPickAssets = computed<UtxoAssetDetail | undefined>(
    () => this.snap().resolvedFundingUtxo?.assets ?? undefined,
  );

  /**
   * Why the last click was refused: the picked funding coin is gone or no
   * longer covers, so the SDK stopped before signing instead of spending a coin
   * the reader never confirmed. In its own signal because the snapshot's error
   * is cleared by the UTXO re-read the refusal starts, while the reader still
   * needs to see why the panel changed.
   */
  readonly fundingReconfirm = signal<CoinSentenceParts | null>(null);

  private readonly coinList = new CoinListState(() => this.fundingCta().kind === 'warning');
  readonly coinListOpen = this.coinList.open;
  readonly showCoinList = this.coinList.shown;
  toggleCoinList(): void { this.coinList.toggle(); }
  openCoinList(): void { this.coinList.show(); }

  /**
   * The SINGLE value the CTA button state AND the funding notice both derive
   * from, so they can never disagree (two surfaces reading one status
   * independently is exactly what split them before). Reads the SDK's
   * `resolvedFundingStatus`, the verdict of the coin that WILL be spent, which
   * honours an explicit manual pick, never the topology-shaped
   * `fundingRecommendation.status`, and never re-decides it: `ready` and
   * `asset-notice` are both fundable (`asset-notice` = a coin carrying assets
   * will be spent, enabled with a visible notice per the FAMILY_UX funding-panel
   * rule); `expert-required` and `insufficient` block; `scanning` (and the
   * pre-scan `null`) hold until the scan answers. Switched EXHAUSTIVELY, so a
   * new status is a compile error here rather than a silently-disabled button.
   */
  readonly fundingCta = computed<
    | { kind: 'ready' }
    | { kind: 'notice'; assets: UtxoAssetDetail | undefined }
    | { kind: 'warning'; cause: ExpertRequiredCause | null; assets: UtxoAssetDetail | undefined }
    | { kind: 'insufficient' }
    | { kind: 'waiting' }
    | { kind: 'scanning' }
    | { kind: 'blocked'; message: ToldSentence }
  >(() => {
    // The change of a transaction sent from this page pays for this one, once a
    // block holds it: the SDK's sentence stands for whatever the status is.
    if (this.snap().insufficientFunds?.kind === 'waiting-for-block') { return { kind: 'waiting' }; }
    const status = this.snap().resolvedFundingStatus;
    switch (status) {
      case 'ready': return { kind: 'ready' };
      case 'asset-notice': return { kind: 'notice', assets: this.resolvedPickAssets() };
      // The cause is the SDK's reading of the recommended coin, the same fact
      // the agent-facing `expertRequiredMessage` is built from, so the warning
      // says why it blocks without re-deriving it from bucket and detail.
      case 'expert-required': {
        const rec = this.snap().fundingRecommendation;
        return { kind: 'warning', cause: expertRequiredCause(rec), assets: rec.recommended?.assets };
      }
      case 'insufficient': return { kind: 'insufficient' };
      case 'scanning': return { kind: 'scanning' };
      // Nothing resolves. The funding coin refused for what sits on the sat the
      // new cat goes onto has the SDK's sentence; otherwise the coins are still
      // being read.
      case null: {
        const refusal = this.snap().actionInputRefusal;
        return refusal ? { kind: 'blocked', message: { text: refusal.userMessage, counts: refusal.userMessageCounts } } : { kind: 'scanning' };
      }
    }
    const _exhaustive: never = status;
    return _exhaustive;
  });

  /** The mint is fundable when a clean coin auto-covers (`ready`) or a coin with
   *  named assets covers on a separate-address wallet (`notice`: CTA stays ENABLED
   *  with the notice shown before the click). `warning` (`expert-required`, for
   *  any of its three causes), `insufficient` and `scanning` leave it unfundable
   *  until the user acts in the picker. Derived from {@link fundingCta} so the
   *  button can't enable while the notice says otherwise. */
  readonly hasFundingSource = computed(() => {
    const kind = this.fundingCta().kind;
    return this.snap().previewUpToDate && (kind === 'ready' || kind === 'notice');
  });

  /** What is missing when no coin pays, or what to wait for: the SDK's sentence, or null. */
  readonly insufficientFunds = computed(() => this.snap().insufficientFunds);

  /** Why the `warning` state blocks (`ExpertRequiredCause`); only `unknown-content` offers another scan. Null outside the `warning` state. */
  readonly warningCause = computed(() => {
    const cta = this.fundingCta();
    return cta.kind === 'warning' ? cta.cause : null;
  });

  // State-machine projections: read-only views of the snapshot's `state`
  // shaped to match the template bindings so the HTML stays unchanged.
  private state = computed(() => this.snap().state);
  readonly utxoLoading = computed(() => this.state() === 'loading-utxos');
  /** The lists behind every count in the snapshot's `userMessage`, shown next to the error that prints it. */
  readonly errorCounts = computed(() => this.snap().userMessageCounts);
  // A failure shows the SDK's `userMessage`, one plain sentence with what to
  // do, named by its kind (a coin read, a pricing, a send); the raw
  // `errorMessage` stays for agents and logs.
  readonly utxoError = computed(() =>
    this.state() === 'error' && !this.snap().successTxId && !this.isMintingFlow()
      ? this.snap().userMessage ?? ''
      : '',
  );
  readonly mintCat21Loading = computed(() => this.state() === 'minting');
  readonly watchOnly = KnownOrdinalWalletType.xpub;
  /** The wallet has signed and the result is on its way: it can no longer be cancelled there. */
  readonly isSigned = computed(() => this.snap().isSigned);
  /** The SDK's sentence while the wallet that was asked is gone and its answer still open. */
  readonly requestLeftOpen = computed(() => this.snap().requestLeftOpen);

  /** "Stop waiting": a signature that still arrives sends nothing. */
  stopWaiting(): void {
    this.orchestrator.abandonSignature();
  }

  readonly mintCat21Success = computed(() => {
    const txId = this.snap().successTxId;
    return this.state() === 'success' && txId ? { txId } : undefined;
  });
  /** What the new cat's sat already carries and leaves the wallet: one checkbox per request. */
  readonly consentRequests = computed(() => this.snap().assetConsentRequests);
  /** What the new cat's sat already carries that stays the wallet's own: information, never a gate. */
  readonly landingInfo = computed(() => this.snap().landingInfoDetails);
  /** False while a request is not confirmed; the button waits for it. */
  readonly assetConsentGiven = computed(() => this.snap().assetConsentGiven);

  /**
   * The SDK's sentence above the checkboxes when the funding coin's sat needs a
   * confirmation (`funding-sat-unconfirmed`, `funding-sat-position-unknown`,
   * "... Confirm it below to use this coin."), or when a confirmation given
   * no longer matches what goes along (`asset-consent-stale`). Every other
   * refusal a checkbox lifts stays unsaid: the checkboxes speak for it.
   */
  readonly consentLead = computed(() => {
    const refusal = this.snap().actionInputRefusal;
    return this.consentRequests().length && refusal && isConsentRefusalCode(refusal.code) ? { text: refusal.userMessage, counts: refusal.userMessageCounts } : null;
  });

  /**
   * True while the coin that would pay is refused for what sits on the sat
   * the new output lands on. The rows stay, so the person can confirm it or
   * choose another coin.
   */
  readonly fundingRefused = computed(() => this.snap().actionInputRefusal?.role === 'funding');

  /** The SDK's sentence for a funding coin refused outright (no checkbox lifts it), or null. */
  readonly blockedReason = computed(() => {
    const cta = this.fundingCta();
    if (this.consentRequests().length) { return null; }
    return cta.kind === 'blocked' ? cta.message : null;
  });

  /** The ticked confirmations from the asset-consent block, handed to the SDK, which re-decides. */
  onAssetConsents(consents: AssetConsent[]): void {
    this.orchestrator.setAssetConsents(consents);
  }

  readonly mintCat21Error = computed(() =>
    this.state() === 'error' && this.isMintingFlow()
      ? this.snap().userMessage ?? ''
      : '',
  );

  /** Whether the SDK takes a click now: a failed attempt keeps the button off until its reason is gone. */
  readonly takesClick = computed(() => awaitsClick(this.snap()));

  /**
   * The last attempt may be on its way, so no change to the form gives the
   * button back: a second one could pay twice. "Start over" leads to a new
   * form, and the list at the top of the page goes on showing the attempt.
   */
  readonly canStartOver = computed(() => {
    const shown = this.snap();
    return !!this.mintCat21Error() && !this.takesClick() && shown.failureCode !== 'wallet-not-connected' && failureOutlivesWallet(shown);
  });

  /** The mint of the last click, with its txid once it was handed to our node. */
  private attempt: { txid: string | null } = { txid: null };
  /** The txid of the last click's mint, set once the list below the form was read again. */
  private readonly attempted = signal<string | null>(null);

  /**
   * A failed mint that may be on the network all the same and is not on the
   * list below, because the browser could not keep it. The error names its
   * txid then: nothing else on the page does.
   */
  readonly unlistedTxid = computed(() => {
    const txid = this.attempted();
    const { failureCode } = this.snap();
    if (txid === null || failureCode === null || !this.mintCat21Error()) { return null; }
    if (isSurelyUnsent(failureCode, { sentBefore: this.attemptSignedOutside() })) { return null; }
    return this.history.entries().some((e) => historyEntryTxid(e) === txid) ? null : txid;
  });
  readonly clip = new CopyText();

  /** A new click or another wallet: the last mint's txid belongs to neither. */
  private newAttempt(): { txid: string | null } {
    this.attempted.set(null);
    this.clip.reset();
    return this.attempt = { txid: null };
  }

  /** A wallet outside the browser can send what it signed by itself. */
  private readonly attemptSignedOutside = signal(false);

  // We've-already-tried-to-mint marker so the error gets attributed to
  // the right alert (utxo loading error vs mint error). Flipped on
  // mint() click, and back when the person mints another cat.
  private mintAttempted = false;
  private isMintingFlow(): boolean { return this.mintAttempted; }

  checkerError = '';

  /**
   * Whether the connected wallet hands out one address for both payments and
   * ordinals. Delegates to the SDK's {@link usesSingleAddress} so the
   * definition lives in one place and can't drift: it compares the two
   * addresses actually returned, covering every single-address wallet
   * (UniSat, Wizz, OKX, Binance, Alby) without a per-wallet list. When it
   * holds, every payment UTXO is also potentially an asset-bearing UTXO, so
   * a payment made anywhere can spend the sat a cat lives on.
   */
  isSingleAddressWallet(wallet: WalletInfo | null | undefined): boolean {
    return usesSingleAddress(wallet);
  }

  /**
   * The approved single-address custody caveat, printed verbatim (never
   * rewritten). Called with the 'cats' noun because a CAT-21 mint puts a cat
   * on the single address, and with the connected wallet's display label so
   * the sentence names it ("Your UniSat wallet keeps..."). The SDK owns the
   * wording and the opener grammar, so a refinement is a pin bump, not a copy
   * edit here.
   */
  custodyCaveat(wallet: WalletInfo | null | undefined): string {
    return singleAddressCaveat('cats', wallet ? KnownOrdinalWallets[wallet.type]?.label : undefined);
  }

  /**
   * The custody caveat split for the form: its first sentence is the one muted
   * line a person sees, the rest opens behind "Why?" (HQ FORM-CONCEPT.md, one
   * line in the notice box). The SDK text is shown unchanged, only split.
   */
  custodyCaveatParts(wallet: WalletInfo | null | undefined): { first: string; rest: string } {
    return splitCaveat(this.custodyCaveat(wallet));
  }

  get recommendedFundingSats(): number {
    const rate = this.cfeeRate.value;
    return calculateRecommendedFundingSats(Number.isFinite(rate) && rate > 0 ? rate : 1);
  }

  form = new FormGroup({
    // Floor = the SDK's BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE (Bitcoin Core's
    // default -minrelaytxfee; the constant's doc carries the sourced value +
    // version). Below it a tx won't relay on a default-config node.
    // Nullable on purpose: the fee input is a text field (see feeRateDisplay /
    // onFeeRateInput), and empty or non-numeric entry sets the control to null
    // so `required` fires. Never NaN, which would slip past min/max.
    feeRate: new FormControl<number | null>(1, {
      // Cap at the SDK gate's 1000 sat/vB ceiling and reject non-finite rates
      // (Infinity from a `1e999` input, NaN) before they reach the funding calc
      // or the orchestrator. Mirrors inscribe-mint.
      validators: [Validators.required, Validators.min(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE), Validators.max(FEE_RATE_INPUT_MAX_SAT_PER_VBYTE)],
    }),
  });
  cfeeRate = this.form.controls.feeRate;

  /**
   * The fee input's DISPLAYED string. The input is `type="text"` rather than
   * `type="number"` so its separator is always a dot, matching the fee presets,
   * instead of the browser locale's (a German browser renders type=number 0.2
   * as "0,2" while the presets stay "0.2"). Holds the raw keystrokes so entry
   * is never snapped mid-typing; {@link onFeeRateInput} coerces it to the
   * numeric control value.
   */
  feeRateDisplay = '1';


  ngOnInit(): void {
    // The first recommendation offers the fee field its first value (feeSeed).
    this.recommendedFees$.pipe(take(1)).subscribe(({ fastestFee }) => this.feeSeed.offer(shownFeeRate(fastestFee)));

    this.cfeeRate.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((rate) => {
      if (rate && Number.isFinite(rate)) this.orchestrator.setFeeRate(rate);
    });

    // On wallet change: push the new wallet into the orchestrator (setWallet
    // fetches its UTXOs + recomputes) and wipe the scanner cache (the previous
    // wallet's UTXO outpoints aren't relevant to the new one and would otherwise
    // accumulate forever). Initial null → wallet excluded from the reset: the
    // scanner is already empty and a reset would clobber any scan state the
    // pipeline pushed mid-connect.
    // takeUntilDestroyed: connectedWallet$ is the root WalletService's
    // never-completing BehaviorSubject, so the `this`-capturing subscription
    // must be torn down or every visit to this routed component leaks.
    // connectedWallet$ is the raw WalletService BehaviorSubject, not the
    // bucket-deduped derived stream, so it replays the SAME wallet identity on
    // every onAccountChange (Xverse and cat21wallet fire that repeatedly on
    // regtest and on chain-changes). setWallet unconditionally drops the
    // orchestrator to 'loading-utxos' and refetches, which tears the Mint
    // button out of the DOM for a frame (*ngIf="!utxoLoading()") and swallows
    // an in-flight click. Dedupe on the full identity tuple the orchestrator
    // consumes so only a real wallet change reaches setWallet.
    let lastWalletKey: string | null = null;
    let lastWalletAddress: string | null = null;
    this.connectedWallet$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((w) => {
      const key = w
        ? `${w.type}|${w.ordinalsAddress}|${w.paymentAddress}|${w.paymentPublicKey}`
        : null;
      if (key === lastWalletKey) return;
      lastWalletKey = key;
      this.newAttempt();

      void this.orchestrator.setWallet(
        w
          ? {
              type: w.type,
              ordinalsAddress: w.ordinalsAddress,
              paymentAddress: w.paymentAddress,
              paymentPublicKey: w.paymentPublicKey,
            }
          : null,
      );
      const addr = w?.ordinalsAddress ?? null;
      if (lastWalletAddress !== null && addr !== lastWalletAddress) {
        this.scanner.reset();
      }
      lastWalletAddress = addr;
    });
  }

  /**
   * The fee field's first value, the first recommendation (the High segment's
   * rate as the fee bar shows it, so field and bar name the same number). It
   * never lands under the cursor: see {@link FeeSeed}.
   */
  readonly feeSeed = new FeeSeed((rate) => {
    this.cfeeRate.setValue(rate);
    this.feeRateDisplay = String(rate);
    this.orchestrator.setFeeRate(rate);
    this.cd.markForCheck();
  });

  setFeeRate(feeRate: number): void {
    this.feeSeed.userSet();
    this.form.patchValue({ feeRate });
    this.feeRateDisplay = String(feeRate);
  }

  /** The message under the fee field, the SDK's words for every family page; null while the rate is usable. */
  feeRateError(): string | null {
    return feeRateInputError(this.cfeeRate.value);
  }

  /**
   * Fee input handler. Keeps the raw keystrokes in {@link feeRateDisplay} (so
   * typing is never snapped) and reads them with the SDK's `parseFeeRateInput`:
   * a comma is the decimal point, and empty or non-numeric input clears the
   * control to null so `required` fires (never a NaN that would pass min/max).
   */
  onFeeRateInput(raw: string): void {
    this.feeSeed.userSet();
    this.feeRateDisplay = raw;
    this.cfeeRate.setValue(parseFeeRateInput(raw));
  }

  /** Template handler: user clicked "Use this UTXO" on an expert-mode row. A row
   *  that can't fund the mint at the current rate is unpickable: the rule lives
   *  HERE, in the handler, not only in the template's hidden button, so a coin
   *  the user can't spend can never become the selection (FAMILY_UX). */
  selectPaymentOutput(row: ViableSimulation): void {
    if (!row.available) { return; }
    this.orchestrator.setSelectedUtxo(row.paymentOutput);
    // Choosing a coin closes the list, as a second click on "Change" does.
    this.coinList.open.set(false);
  }

  /** Template handler: per-row "Scan anyway" / "Retry scan" button. The row's
   *  own scan runs first, because `rescanFunding()` scans only the coins that
   *  cover the mint, and a row that does not cover would keep its old badge.
   *  A retried row then re-decides the funding once its scan answers: the
   *  verdict was taken while that coin's content was unknown, and
   *  `rescanFunding()` brings the recommendation and a pin's
   *  `contents-changed` up to the new scan. */
  scanRow(row: ViableSimulation): void {
    const retried = row.bucket === 'failed';
    this.scanner.scan(`${row.paymentOutput.txid}:${row.paymentOutput.vout}`).subscribe({
      complete: () => { if (retried) { void this.orchestrator.rescanFunding(); } },
    });
  }

  /** Template handler: "Retry scan" in the unknown-content warning. Re-reads
   *  the funding set; the recompute classifies every covering coin again, and
   *  the scanner re-attempts a failed scan rather than serving it from cache. */
  retryFundingScan(): void {
    void this.orchestrator.refreshUtxos();
  }

  /** Template handler: form submit / mint button. */
  mintCat21(wallet: WalletInfo): void {
    this.mintAttempted = true;
    const attempt = this.newAttempt();
    this.attemptSignedOutside.set(wallet.type === KnownOrdinalWalletType.xpub);
    // A new click confirms the coin the panel shows now.
    this.fundingReconfirm.set(null);
    // Watch-only (xpub) wallets sign via the export/paste bridge; injected
    // wallets ignore the callback, so it is passed unconditionally. The
    // orchestrator's `mint` expects a Promise-returning prompt, so bridge the
    // service's Observable through `firstValueFrom`. Success / error land in the
    // snapshot (state + successTxId / errorMessage) via the `subscribe` binding;
    // the markForCheck here is belt-and-suspenders for the OnPush view.
    const prompt = (unsigned: { base64: string; hex: string }) =>
      firstValueFrom(this.psbtExportPrompt.promptForSignedPsbt(unsigned, 'cat21-mint'));
    this.orchestrator.mint(prompt)
      // Whatever the attempt left in the history is in the list below the form.
      .then(
        ({ txId }) => { this.cd.markForCheck(); return this.history.attemptSucceeded(txId); },
        (err: unknown) => { this.onMintFailed(err); return this.history.attemptFailed(); },
      )
      .catch((err: unknown) => console.error('[cat21-mint] the past mints cannot be read:', err))
      .then(() => { if (this.attempt === attempt) { this.attempted.set(attempt.txid); } });
  }

  /**
   * A refused or failed mint. The snapshot already carries the person-facing
   * message. A `FundingSelectionChangedError` (the picked coin is gone or no
   * longer covers, nothing was signed) also releases the stale pin, because the
   * SDK re-checks it on every attempt and would refuse every one, and re-reads
   * the coins, so the panel names the coin that would be spent now, with
   * whatever it carries, and the next click confirms THAT coin.
   */
  private onMintFailed(err: unknown): void {
    if (isFundingSelectionChangedError(err)) {
      this.fundingReconfirm.set(err.messageParts);
      this.orchestrator.setSelectedUtxo(null);
      void this.orchestrator.refreshUtxos();
    }
    this.cd.markForCheck();
  }

  /**
   * The etching txid for a rune, for the /tx/<etching> link, or null while it's
   * unresolved or has none (reserved runes → plain text). Pure read of the
   * resolver signal: resolution is kicked off from paymentOutputs$ on scan
   * change, not here, so this getter has no side effect during render. The
   * signal read re-renders the row when the lookup lands.
   */
  /**
   * The muted line above the open coin list while the page waits for a pick:
   * how to go on, from the SDK, with the lists behind any count in it. What
   * the coin carries is said by the notice box and the coin cards. Bound to
   * the resolved status: the recommendation describes the coins, so it stays
   * expert-required after one has been picked.
   */
  readonly expertListLine = computed(() =>
    this.snap().resolvedFundingStatus === 'expert-required' ? expertRequiredListDetails(this.snap().fundingRecommendation) : null);

  /**
   * The notice box for the coin the action will spend, from the SDK. The coin
   * goes in unchanged: it carries `landingCovered`, everything an info line or
   * a confirmation box already names, which the notice leaves out; the notice
   * names only what returns home as change.
   */
  noticeView(wallet: WalletInfo | null | undefined): FundingNoticeView | null {
    return noticeFor(this.snap().resolvedFundingUtxo, this.snap().resolvedFundingStatus, wallet, (name) => this.runeTxEtching(name));
  }

  /**
   * The notice box while the funding is blocked (expert-required), from the
   * SDK: the best-fit coin as the recommendation carries it, with its scan
   * answer and with where each of its assets would go. So the SDK's words
   * cover assets that stay, assets that leave, assets the scan could not name,
   * a scan that got no answer, and found assets beside content ord could not
   * check.
   */
  warningView(wallet: WalletInfo | null | undefined): FundingNoticeView | null {
    const pick: FundingNoticePick = this.snap().fundingRecommendation.recommended ?? { bucket: 'failed' };
    return noticeFor(pick, this.snap().resolvedFundingStatus, wallet, (name) => this.runeTxEtching(name));
  }

  /** The line for a replaced pick whose reason has no sentence of the page's own, from the SDK. */
  readonly droppedLine = droppedLineOf;

  readonly amountPieces = amountPieces;

  /** A sentence of the SDK with the value of each amount in the visitor's currency, from the SDK. */
  readonly sentence = sentenceWithFiat;

  /** A sat amount in the visitor's currency at the live rate, from the SDK; null without a rate. */
  readonly fiat = fiatOf;

  /** Sats with the fiat half in parentheses, for an amount inside a sentence. */
  readonly money = moneyOf;

  /** A sat amount as every family surface writes it ("21 000 sats"), from the SDK. */
  readonly sat = formatSatAmount;

  /** `<txid>:<vout>` with only its txid shortened, from the SDK. */
  readonly shortOutpoint = shortenOutpoint;

  /** Whether a value can be shown as an amount: the formatters refuse anything else. */
  readonly isSatAmount = isSatAmount;
  /** A whole number grouped the same way, for sizes in vB beside the amounts. */
  readonly grouped = formatSats;
  /** A txid shortened the SDK's way ("c1eac1ea…c1eac1ea"), as the coin cards show it. */
  readonly shortId = (id: string): string => shortenIdentifier(id);
  /** The SDK's row names for the Details ledger, shared by every family form. */
  readonly ledger = LEDGER_LABELS;

  /** The SDK's words for the cost line, its Details toggle, the coin-list link and the coin list's heading, shared by every family form. */
  readonly costLine = COST_LINE_LABELS;

  /** The coin list's accessible label, from the SDK. */
  readonly coinListAriaLabel = COIN_LIST_ARIA_LABEL;
  /** A test id for one content line of a card. */
  readonly coinLineTestId = coinLineTestId;
  readonly trackAssetLine = trackAssetLine;
  readonly trackCoin = trackCoin;

  /** What the landing check found on `row`'s landing sat, from the SDK (`landingRefusal`), or null. */
  landingMark(row: ViableSimulation): LandingRefusal | null {
    return landingMarkOf(row, this.snap());
  }

  /** Every string of `row`'s card, from the SDK's `coinCardView`. */
  coinCard(row: ViableSimulation, fiat: FiatRate | null): CoinCardView {
    return coinCardOf(row, this.snap(), this.candidateFee(row) ?? null, (name) => this.runeTxEtching(name), fiat);
  }

  runeTxEtching(name: string): string | null {
    return this.runeResolver.resolved().get(name) ?? null;
  }

  /**
   * The success-panel "mint another" action: a fresh form on the same page.
   * The page stays loaded, because the SDK keeps the coins this page has spent
   * for as long as it is, and the index may still list them as free. The fee
   * rate in the field stands, so the orchestrator gets it again.
   */
  mintAnother(): void {
    this.newAttempt();
    this.mintAttempted = false;
    this.attemptSignedOutside.set(false);
    this.fundingReconfirm.set(null);
    this.coinList.open.set(false);
    this.orchestrator.reset();
    if (this.cfeeRate.value && this.cfeeRate.valid) { this.orchestrator.setFeeRate(this.cfeeRate.value); }
    this.cd.markForCheck();
  }

  toNumber(n: bigint): number {
    return Number(n);
  }

  /**
   * The simulation for the coin the mint will actually spend: the SDK's
   * `resolvedFundingUtxo`, which honours a pick the SDK still accepts and is
   * otherwise the recommendation the mint may spend on its own. This is why
   * the total below shows in the collapsed default, before anyone opens the
   * picker, and why it is absent while the funding is blocked: a blocked coin
   * is not what anyone pays.
   */
  activeSimulationView(): UtxoSimulationView | null {
    return this.activeSimulation();
  }

  private activeSimulation(): UtxoSimulationView | null {
    const coin = this.snap().resolvedFundingUtxo;
    if (!coin) { return null; }
    const key = outpointKey(coin);
    return this.snap().simulations.find((s) => outpointKey(s.utxo) === key)?.simulation ?? null;
  }

  /**
   * The exact sats that leave the wallet for the mint: the miner fee plus the
   * cat's postage output. Change returns to the payment address (or, if it
   * would fall below the dust limit, is already folded into
   * `finalTransactionFee`), so fee + amountToRecipient is the net debit in
   * both cases. Null until a funding source exists (auto-recommended or
   * user-picked). Surfaced so the collapsed default answers "what will this
   * cost" without expanding the expert picker, matching the inscribe form.
   */
  totalMintSpendSats(): number | null {
    const sim = this.activeSimulation();
    return sim ? this.toNumber(sim.finalTransactionFee) + this.toNumber(sim.amountToRecipient) : null;
  }

  /**
   * The SDK's per-coin fee rows keyed by outpoint. The picker reads the fee's
   * three-state meaning (emits change / over-pays / cannot fund) from HERE, the
   * one shared computation every surface consumes, so the number and its
   * interpretation can't drift from cat21.space and cubes. Rebuilt on each
   * snapshot; a small Map so a row lookup is O(1) rather than a scan per row.
   */
  private candidateFeeByOutpoint = computed(
    () => new Map(this.snap().candidateFees.map((f) => [outpointKey(f), f] as const)),
  );

  /**
   * What the coin being spent pays beyond the chosen rate: the snapshot's
   * `resolvedAbsorbedSubDustSats`, change too small to come back, already
   * inside the network fee. 0 when the coin pays the rate or nothing resolves.
   */
  activeLeftoverSats(): number {
    return this.snap().resolvedAbsorbedSubDustSats ?? 0;
  }

  /** The shared per-coin fee row for a picker row, or undefined if not computed yet. */
  candidateFee(row: ViableSimulation): CandidateFeeRow | undefined {
    return this.candidateFeeByOutpoint().get(outpointKey(row.paymentOutput));
  }

  /** Total coins the wallet has (all simulation rows). The picker caps how many
   *  it renders, so the template states "Showing N of {{ totalCoinCount() }}"
   *  when it truncates: a silent cut reads as coins gone missing (FAMILY_UX). */
  totalCoinCount(): number {
    return this.snap().simulations.length;
  }

}
/* jscpd:ignore-end */
