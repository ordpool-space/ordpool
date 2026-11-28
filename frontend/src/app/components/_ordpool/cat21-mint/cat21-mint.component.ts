import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { BehaviorSubject, catchError, combineLatest, filter, firstValueFrom, interval, map, of, shareReplay, take, tap } from 'rxjs';

import { AUTO_SCAN_MAX_VALUE_SAT, BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, CandidateFeeRow, CandidateFeeState, Cat21ApiService, Cat21MintOrchestrator, Cat21Service, ExpertRequiredCause, KnownOrdinalWallets, MintSnapshot, UtxoSimulationView, SMALL_UTXO_WARNING_THRESHOLD_SAT, TxnOutput, UtxoAssetDetail, UtxoContent, UtxoContentScanner, UtxoScanBucket, UtxoScanState, UtxoSimulationRow, WalletInfo, WalletService, addressVerificationChunks, bucketOf, calculateRecommendedFundingSats, classifyCandidateFee, expertRequiredCause, isFundingSelectionChangedError, outpointKey, runeNamesFromContent, singleAddressCaveat, usesSingleAddress } from 'ordpool-sdk';
import { fundingReconfirmNotice, FundingReconfirmNotice } from '../funding-reconfirm';
import { FiatRate, fiatRate$, satsToFiat } from '../fiat-available';
import { shownFeeRate } from '../shown-fee-rate';
import { bitcoinNetwork, cat21Config, fundingContentScan } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '../../../services/state.service';
import { SeoService } from '../../../services/seo.service';
import { PsbtExportPromptService } from '../psbt-export-prompt/psbt-export-prompt.service';
import { runeLabel } from '../rune-label.helper';
import { RuneEtchingResolverService } from '../rune-etching-resolver.service';
import { cat21CatUrl, cat21SatUrl, numberedCats } from '../funding-asset-list/funding-asset-list.component';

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
   *  row flipping. The picker no longer hides these — hiding them read as coins
   *  gone missing rather than coins too small. */
  available: boolean;
}

/** How often to re-read the funding set while WAITING for funds (status
 *  `insufficient`). Off once a covering coin appears, so a funded page never
 *  polls. 15s balances "the CTA lights up soon after my deposit confirms"
 *  against per-tab electrs cost. */
const FUNDING_REFRESH_INTERVAL_MS = 15_000;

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
    getUtxos: (addr) => firstValueFrom(this.cat21.getUtxos(addr)),
    scan: this.fundingScan,
    broadcast: (hex) => firstValueFrom(this.cat21.postTransaction(hex)),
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

    // Re-read the funding set while the page is WAITING for funds, so the CTA
    // enables when they arrive without a manual reload. The orchestrator reads
    // its UTXO set once, on connect: a page connected while a funding tx is
    // still unconfirmed would otherwise sit disabled forever, and no fee change
    // fixes it because the fee rate is not what is missing. Bounded on purpose:
    // it only hits electrs while the status is `insufficient` (nothing covers
    // yet) and goes quiet the moment a covering coin appears. refreshUtxos is a
    // no-op with no wallet and preserves the fee rate + expert pick (it re-runs
    // setWallet with the SAME wallet, so the wallet-changed reset never fires).
    interval(FUNDING_REFRESH_INTERVAL_MS).pipe(
      filter(() => this.fundingStatus() === 'insufficient'),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => { void this.orchestrator.refreshUtxos(); });
  }

  /** Asset-detail link bases sourced from cat21Config so dev / regtest / prod stay aligned with the scanner's own endpoints. */
  readonly ordReviewBase = this.config.ordApiUrl;
  readonly cat21OrdReviewBase = this.config.cat21OrdApiUrl;

  /**
   * cat21.space sat-page link, for the cats and for a rare sat on a funding
   * UTXO. All cats at an outpoint share offset 0, so one sat page lists every
   * one and shows where each sits now. The mint tx would mislead here: it shows
   * where a cat started, not where it is after a transfer. A rare sat is
   * identified by its sat number, which the same page resolves.
   */
  readonly satUrl = cat21SatUrl;
  /** cat21.space's page for a cat, by its cat number. */
  readonly catUrl = cat21CatUrl;
  /** A picker row's cats by number, or null to keep the count and the sat page. */
  readonly numberedCats = numberedCats;

  /** Auto-scan threshold echoed into the template for the "Scan anyway" hint. */
  readonly autoScanThreshold = AUTO_SCAN_MAX_VALUE_SAT;

  // ordpool's framework StateService streams recommended fees via the
  // websocket the mempool UI already runs, so the fee seed + tier buttons
  // stay on that live source (matches the rest of ordpool's freshness).
  recommendedFees$ = inject(StateService).recommendedFees$;
  /** The live fiat rate, or null; without one the form shows sats alone. */
  readonly fiatRate$ = fiatRate$(inject(StateService));
  readonly satsToFiat = (fiat: FiatRate, sats: number): number => satsToFiat(fiat, sats);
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

  /** Whether `row` is the coin the user picked and the SDK still spends. */
  isPickedRow(row: ViableSimulation): boolean {
    return this.pickedOutpoint() === outpointKey(row.paymentOutput);
  }

  /**
   * The user's pick the SDK replaced, with the reason (`gone`: no longer in
   * the wallet; `below-requirement`: no longer covers at this rate), or null.
   * Rendered beside {@link resolvedFundingCoin}, so the user sees which coin
   * they chose, why it no longer funds the mint and which coin will.
   */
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
  readonly fundingReconfirm = signal<FundingReconfirmNotice | null>(null);

  /** The one sentence every asset notice carries (HQ FORM-CONCEPT.md, the notice box). */
  readonly assetLeaveSentence = 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';

  /** Whether the person opened the coin list ("Change", "See your coins", a notice's action). */
  readonly coinListOpen = signal(false);

  /** The coin list shows when opened, and by itself when the funding needs a deliberate pick. */
  readonly showCoinList = computed(() => this.coinListOpen() || this.fundingCta().kind === 'warning');

  toggleCoinList(): void { this.coinListOpen.update((open) => !open); }

  openCoinList(): void { this.coinListOpen.set(true); }

  /**
   * The SINGLE value the CTA button state AND the funding notice both derive
   * from, so they can never disagree (two surfaces reading one status
   * independently is exactly what split them before). Reads the SDK's
   * `resolvedFundingStatus` — the verdict of the coin that WILL be spent, which
   * honours an explicit manual pick — never the topology-shaped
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
    | { kind: 'scanning' }
  >(() => {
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
      case null: return { kind: 'scanning' };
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
    return kind === 'ready' || kind === 'notice';
  });

  /** The assets the auto-funding coin carries when the CTA is in the `notice`
   *  state, so the template can NAME them (a notice that doesn't say what the
   *  coin carries is not a notice). Null in every other state. A projection of
   *  the single {@link fundingCta} value, not an independent recompute. */
  readonly assetNotice = computed(() => {
    const cta = this.fundingCta();
    return cta.kind === 'notice' ? cta.assets ?? null : null;
  });

  /** Why the `warning` state blocks, for the copy branch: `named-assets`,
   *  `unnamed-assets` or `unknown-content`. Null outside the `warning` state. */
  readonly warningCause = computed(() => {
    const cta = this.fundingCta();
    return cta.kind === 'warning' ? cta.cause : null;
  });

  /** The assets the recommended coin carries in the `named-assets` warning, so
   *  the warning names them the way the notice does. Null otherwise. */
  readonly warningAssets = computed(() => {
    const cta = this.fundingCta();
    return cta.kind === 'warning' && cta.cause === 'named-assets' ? cta.assets ?? null : null;
  });

  /**
   * Whether the recommendation is a coin the mint may spend without a manual
   * pick: `auto` (clean) or `asset-notice` (named assets, separate-address
   * wallet). On `expert-required` the recommendation is only the best fit
   * among blocked coins, so it is neither marked as recommended nor priced as
   * what the user will pay.
   */
  private recommendationActionable = computed(() => {
    const status = this.snap().fundingRecommendation.status;
    return status === 'auto' || status === 'asset-notice';
  });

  // State-machine projections: read-only views of the snapshot's `state`
  // shaped to match the template bindings so the HTML stays unchanged.
  private state = computed(() => this.snap().state);
  readonly utxoLoading = computed(() => this.state() === 'loading-utxos');
  // A coin read that fails shows its own text ("Failed to load UTXOs: …"). The
  // SDK's `userMessage` is a sentence about a transaction that was not sent,
  // which a failed read is not.
  readonly utxoError = computed(() =>
    this.state() === 'error' && !this.snap().successTxId && !this.isMintingFlow()
      ? this.snap().errorMessage ?? ''
      : '',
  );
  // A failed mint shows the SDK's `userMessage`, one plain sentence with what
  // to do; the raw `errorMessage` (a node's reject text) stays for agents and logs.
  readonly mintCat21Loading = computed(() => this.state() === 'minting');
  readonly mintCat21Success = computed(() => {
    const txId = this.snap().successTxId;
    return this.state() === 'success' && txId ? { txId } : undefined;
  });
  readonly mintCat21Error = computed(() =>
    this.state() === 'error' && this.isMintingFlow()
      ? this.snap().userMessage ?? ''
      : '',
  );

  // We've-already-tried-to-mint marker so the error gets attributed to
  // the right alert (utxo loading error vs mint error). Flipped on
  // mint() click; never reset (a successful mint route resets state
  // wholesale via orchestrator.reset() if the user mints again).
  private mintAttempted = false;
  private isMintingFlow(): boolean { return this.mintAttempted; }

  checkerError = '';

  /** Re-exported into the template for the warning copy that displays the literal number. */
  smallUtxoWarningThreshold = SMALL_UTXO_WARNING_THRESHOLD_SAT;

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
    const full = this.custodyCaveat(wallet);
    const end = full.indexOf('. ');
    return end === -1 ? { first: full, rest: '' } : { first: full.slice(0, end + 1), rest: full.slice(end + 2) };
  }

  /**
   * Four-character chunks of an address for verification (SDK helper). Used on
   * the "Fund this address" instruction so a careful person can compare it
   * against what their wallet shows before funding it. The chunks render as
   * inline spans with NO space character between them (the gap is CSS), so a
   * dragged selection or the copy button both yield the raw address.
   */
  addressChunks(address: string | null | undefined): string[] {
    return address ? addressVerificationChunks(address) : [];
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
      validators: [Validators.required, Validators.min(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE), Validators.max(1000)],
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
    // Seeded with the High segment's rate as the fee bar shows it, so the field
    // and the bar name the same number.
    this.recommendedFees$.pipe(take(1)).subscribe(({ fastestFee }) => {
      const rate = shownFeeRate(fastestFee);
      this.cfeeRate.setValue(rate);
      this.feeRateDisplay = String(rate);
      this.orchestrator.setFeeRate(rate);
      this.cd.markForCheck();
    });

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

  setFeeRate(feeRate: number): void {
    this.form.patchValue({ feeRate });
    this.feeRateDisplay = String(feeRate);
  }

  /**
   * Fee input handler. Keeps the raw keystrokes in {@link feeRateDisplay} (so
   * typing is never snapped) and coerces them to the numeric control: a comma
   * decimal is normalised to a dot, and empty or non-numeric input clears the
   * control to null so `required` fires (never a NaN that would pass min/max).
   */
  onFeeRateInput(raw: string): void {
    this.feeRateDisplay = raw;
    const n = parseFloat(raw.replace(',', '.').trim());
    this.cfeeRate.setValue(Number.isFinite(n) ? n : null);
  }

  /** Template handler: user clicked "Use this UTXO" on an expert-mode row. A row
   *  that can't fund the mint at the current rate is unpickable: the rule lives
   *  HERE, in the handler, not only in the template's hidden button, so a coin
   *  the user can't spend can never become the selection (FAMILY_UX). */
  selectPaymentOutput(row: ViableSimulation): void {
    if (!row.available) { return; }
    this.orchestrator.setSelectedUtxo(row.paymentOutput);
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
  mintCat21(_wallet: WalletInfo): void {
    this.mintAttempted = true;
    // A new click confirms the coin the panel shows now.
    this.fundingReconfirm.set(null);
    // Watch-only (xpub) wallets sign via the export/paste bridge; injected
    // wallets ignore the callback, so it is passed unconditionally. The
    // orchestrator's `mint` expects a Promise-returning prompt, so bridge the
    // service's Observable through `firstValueFrom`. Success / error land in the
    // snapshot (state + successTxId / errorMessage) via the `subscribe` binding;
    // the markForCheck here is belt-and-suspenders for the OnPush view.
    const prompt = (unsigned: { base64: string; hex: string }) =>
      firstValueFrom(this.psbtExportPrompt.promptForSignedPsbt(unsigned, 'cat21-mint-unsigned.psbt'));
    this.orchestrator.mint(prompt)
      .then(() => this.cd.markForCheck())
      .catch((err: unknown) => this.onMintFailed(err));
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
      this.fundingReconfirm.set(fundingReconfirmNotice(err.message, err.droppedSelection));
      this.orchestrator.setSelectedUtxo(null);
      void this.orchestrator.refreshUtxos();
    }
    this.cd.markForCheck();
  }

  /** Pass-through to the SDK helper so the template can read rune names off a UtxoContent. */
  runeNames(content: UtxoContent): string[] { return runeNamesFromContent(content); }

  /** Rune name + its raw pile value ({amount,divisibility,symbol}) for each rune on a UTXO. */
  runeEntries(content: UtxoContent): { name: string; value: unknown }[] {
    return Object.entries(content.runes ?? {}).map(([name, value]) => ({ name, value }));
  }

  /** ord-rendered balance + name for a rune row; bare name if the pile shape is off. */
  readonly formatRuneLabel = runeLabel;

  /**
   * The etching txid for a rune, for the /tx/<etching> link, or null while it's
   * unresolved or has none (reserved runes → plain text). Pure read of the
   * resolver signal: resolution is kicked off from paymentOutputs$ on scan
   * change, not here, so this getter has no side effect during render. The
   * signal read re-renders the row when the lookup lands.
   */
  runeTxEtching(name: string): string | null {
    return this.runeResolver.resolved().get(name) ?? null;
  }

  /**
   * The genesis/reveal txid an inscription id points at, for the in-app
   * /tx/<txid> link. An inscription id is `<64-hex-txid>i<index>`; the
   * index suffix is stripped. The tx page renders the inscription from
   * the witness, so it works for unconfirmed txs too.
   */
  txidFromInscriptionId(inscriptionId: string): string {
    return inscriptionId.replace(/i\d+$/, '');
  }

  /** The success-panel "mint another" action: reload for a fresh mint. */
  mintAnother(): void {
    location.reload();
  }

  /** Hover-tooltip text for each bucket badge. */
  bucketTooltip(bucket: UtxoScanBucket): string {
    switch (bucket) {
      case 'clean':
        return 'We checked this UTXO against ord and cat21-ord. No inscriptions, runes, or cats — safe to use as a mint input.';
      case 'assets':
        return 'This UTXO holds at least one inscription, rune, or CAT-21 cat. Spending it for the mint takes the asset off the coin: depending on where it sits in the coin, it goes to whoever this transaction pays, back to you as change, or to the miners. Use "Use anyway" only if you really mean to.';
      case 'unscanned':
        return `Above the auto-scan threshold (${AUTO_SCAN_MAX_VALUE_SAT.toLocaleString()} sat) and very likely a plain payment. Click "Scan" to verify against ord and cat21-ord.`;
      case 'scanning':
        return 'Checking ord and cat21-ord for inscriptions, runes, and cats at this UTXO.';
      case 'failed':
        return 'One of the asset-detection endpoints (ord.ordpool.space or ord.cat21.space) didn\'t respond. Click "Retry scan" to try again.';
    }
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

  /** Whether `row` is the coin the mint will spend (the SDK's `resolvedFundingUtxo`): its radio is checked. */
  isSpentRow(row: ViableSimulation): boolean {
    const coin = this.snap().resolvedFundingUtxo;
    return !!coin && outpointKey(coin) === outpointKey(row.paymentOutput);
  }

  /**
   * Whether `row` is the best fit on an expert-required verdict: the coin the
   * policy would pick if it were allowed to, marked "Best fit, not picked" and
   * never "Recommended" (HQ FORM-CONCEPT.md, the coin list).
   */
  isBestFitRow(row: ViableSimulation): boolean {
    return this.snap().fundingRecommendation.status === 'expert-required' && this.recommendedOutpoint() === outpointKey(row.paymentOutput);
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

  /** The cat's postage output (the sats the freshly minted cat lives on), from
   *  the active funding source. Shown in the total line beside the miner fee. */
  catPostageSats(): number | null {
    const sim = this.activeSimulation();
    return sim ? this.toNumber(sim.amountToRecipient) : null;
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

  /** The shared per-coin fee row for a picker row, or undefined if not computed yet. */
  candidateFee(row: ViableSimulation): CandidateFeeRow | undefined {
    return this.candidateFeeByOutpoint().get(outpointKey(row.paymentOutput));
  }

  /**
   * The four-state reading of this coin's fee — `normal` / `overpay` /
   * `overpay-unknown` / `unavailable` — routed through the SDK's shared
   * {@link classifyCandidateFee} so ordpool's picker cannot drift from
   * cat21.space's reading of the same row. `normal` (no note) when the fee row
   * has not been computed yet.
   */
  feeClass(row: ViableSimulation): CandidateFeeState {
    const cf = this.candidateFee(row);
    return cf ? classifyCandidateFee(cf) : 'normal';
  }

  /**
   * The sub-dust sats folded into the miner fee, for the over-pay note — only
   * when this coin DEFINITELY over-pays (`overpay`). Null for a coin that emits
   * change, an unavailable one, OR one whose fold the simulator cannot see
   * (`overpay-unknown`) — that last one gets its own note rather than being
   * collapsed into a false "no over-pay". A positive value is the FAMILY_UX
   * over-pay signal; never a block, folding sub-dust change is deliberate.
   */
  overPaidSats(row: ViableSimulation): number | null {
    const cf = this.candidateFee(row);
    return cf && classifyCandidateFee(cf) === 'overpay' ? cf.absorbedSubDustSats : null;
  }

  /** Total coins the wallet has (all simulation rows). The picker caps how many
   *  it renders, so the template states "Showing N of {{ totalCoinCount() }}"
   *  when it truncates: a silent cut reads as coins gone missing (FAMILY_UX). */
  totalCoinCount(): number {
    return this.snap().simulations.length;
  }

  /** The auto-recommended funding coin's outpoint, or null before one exists. */
  private recommendedOutpoint = computed(() => {
    const rec = this.snap().fundingRecommendation.recommended;
    return rec ? outpointKey(rec) : null;
  });

  /**
   * Whether this row is the coin selection would pick on its own. Marked IN
   * PLACE (a badge on its natural value-sorted row), never sorted to the top:
   * the cost column exists so a reader can see the recommended coin is cheaper
   * for a reason, and "why not the cheaper one above it?" is only answerable
   * while that cheaper row stays visible above it (FAMILY_UX). Only for an
   * actionable recommendation: the badge's "safest, best-fit coin" tooltip
   * would be false on a coin the funding policy blocks.
   */
  isRecommendedRow(row: ViableSimulation): boolean {
    return this.recommendationActionable() && this.recommendedOutpoint() === outpointKey(row.paymentOutput);
  }
}
/* jscpd:ignore-end */
