import { IconName } from '@fortawesome/fontawesome-common-types';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, DestroyRef, effect, inject, OnInit, signal } from '@angular/core';
import { backoffTicks } from '@app/shared/ordpool-backoff';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, FormControl, FormGroup, Validators } from '@angular/forms';
import { BehaviorSubject, combineLatest, debounceTime, filter, firstValueFrom, map, shareReplay, Subject, take, tap } from 'rxjs';

import { detectMimeType } from 'ordpool-parser';
import { isSatAmount, AUTO_SCAN_MAX_VALUE_SAT, BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, DEFAULT_MAX_BATCH_CONTENT_BYTES, InscribePreview, RevealBreakdown, RevealCostPart, RevealPartName, RevealWeightVerdict, Cat21Service, CoinSentenceParts, CompressionAssessment, ExpertRequiredCause, INSCRIBE_POSTAGE_SATS, InscribeMintOrchestrator, InscribeOperationGateResult, InscribeSnapshot, InscribeUtxoSimulation, AssetConsent, InscriptionContentEncoding, InscriptionExistence, KnownOrdinalWallets, SimulateInscribeFeesResult, TxnOutput, UtxoAssetDetail, UtxoContentScanner, UtxoScanBucket, UtxoScanState, WalletInfo, WalletService, assessCompression, bucketOf, checkInscriptionsExist, encodeCborDeterministic, findRareSatsInOutputs, getMinimumUtxoSize, expertRequiredCause, InscribeBatchContent, InscribeSatTarget, inscribeSatSourceFromRow, inscribeUserMessage, InscribeInputError, InscribeRevealPendingError, isFundingSelectionChangedError, outpointKey, SatPickerRow, singleAddressCaveat, usesSingleAddress, validateInscribeOperation, COIN_LIST_ARIA_LABEL, CoinCardView, formatSatAmount, formatSats, shortenIdentifier, shortenOutpoint, FundingNoticePick, FundingNoticeView, expertRequiredListDetails, LEDGER_LABELS, COST_LINE_LABELS, parseFeeRateInput, feeRateInputError, FEE_RATE_INPUT_MAX_SAT_PER_VBYTE, isConsentRefusalCode, sentenceWithFiat, parseSatAmountInput, SAT_AMOUNT_INPUT_ERROR, LandingRefusal, ToldSentence, awaitsClick, failureOutlivesWallet, REPEAT_INSCRIBE, KnownOrdinalWalletType } from 'ordpool-sdk';
import { shownFeeRate } from '../shown-fee-rate';
import { FeeSeed } from '../fee-seed';
import { CoinListState, coinCardOf, coinLineTestId, amountPieces, droppedLineOf, fiatOf, moneyOf, landingMarkOf, noticeFor, splitCaveat, trackAssetLine, trackCoin } from '../calm-form';
import { FiatRate, fiatRate$ } from '../fiat-available';
import { bitcoinNetwork, cat21Config, fundingContentScan } from '@app/services/ordinals/sdk-tokens';

import { environment } from '../../../../environments/environment';

import { StateService } from '../../../services/state.service';
import { SeoService } from '../../../services/seo.service';
import { OpenSendsService } from '../open-sends/open-sends.service';
import { RevealToSend, WalletHistoryService } from '../wallet-history/wallet-history.service';
import { PsbtExportPromptService } from '../psbt-export-prompt/psbt-export-prompt.service';
import { RuneEtchingResolverService } from '../rune-etching-resolver.service';

/** One funding UTXO joined with its content-scan bucket. */
/**
 * What the cost line and Details show, from the SDK: the funding coin's
 * `preview` once a wallet is connected, the simulator's result before.
 */
export interface InscribeCostView {
  totalSats: number;
  vsize: number;
  commitVsize: number;
  commitFeeSats: number;
  revealVsize: number;
  revealFeeSats: number;
  postageSats: number;
  /** Change back to the payment address; null before a wallet is connected or when it is below dust. */
  changeSats: number | null;
  breakdown: RevealBreakdown;
}

/** One row of the reveal's cost by part, as Details lists it. */
export interface InscribeCostRow {
  label: string;
  feeSats: number;
  vbytes: number;
}

/** How Details names each part of an inscription (the SDK's REVEAL_PART_NAMES). */
const REVEAL_PART_LABELS: Record<RevealPartName, string> = {
  body: 'File',
  contentType: 'Content type',
  metadata: 'Metadata',
  properties: 'Title, traits, gallery',
  note: 'Note',
  parent: 'Parent',
  delegate: 'Delegate',
  otherFields: 'Other fields',
};

export interface ViableInscribeSimulation {
  /** The inscribe simulation for this coin; null when the coin can't fund the
   *  inscription at the current fee rate (`available === false`). */
  simulation: SimulateInscribeFeesResult | null;
  paymentOutput: TxnOutput;
  scan: UtxoScanState;
  bucket: UtxoScanBucket;
  /** Whether this coin can fund the inscription at the current fee rate. A false
   *  row is rendered "can't fund at this rate", dimmed and unpickable (FAMILY_UX):
   *  the rate is named as the variable so a user lowering it can predict the row
   *  flipping. The picker shows these rather than hiding them. */
  available: boolean;
}

/** The uploaded file resolved to inscription-ready bytes + a content-type. */
interface PickedFile {
  name: string;
  bytes: Uint8Array;
  contentType: string;
  sizeBytes: number;
}

/** One batch entry: a picked file plus its optional per-inscription options. */
interface BatchEntry extends PickedFile {
  /** ord's per-entry title; empty omits it. */
  title: string;
  /** Where THIS inscription goes (separate-outputs); empty = the shared recipient. */
  destination: string;
}

/**
 * On-chain body-size ceiling for a single inscription, and for all files of a
 * batch together (one reveal carries them all). Matches the SDK
 * gate's DEFAULT_MAX_CONTENT_BYTES, which keeps the reveal under standard
 * relay. Enforced client-side here for instant feedback; the gate is
 * still the hard backstop.
 */
const MAX_CONTENT_BYTES = 350_000;

/** JavaScript MIME types are blocked (XSS-flavoured inscribers). */
/** How often to re-read the funding set while WAITING for funds (a file is set
 *  and the status is `insufficient`). Off once a covering coin appears, so a
 *  funded page never polls. Matches the mint page. */
/** Funding refresh while nothing covers: waits from 15 s growing to 2 min, 60 polls over 58 to 116 minutes (half of each wait random), then the page waits for the visitor. */
const FUNDING_REFRESH_POLLS = { maxAttempts: 60, baseMs: 15_000, maxMs: 120_000 };

const BLOCKED_CONTENT_TYPES = [
  'application/javascript',
  'text/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'text/ecmascript',
];

/* jscpd:ignore-start -- deliberately parallel money-path page: ordpool.space's inscribe-mint
   and cat21-mint mirror each other's wallet-connect, funding-picker and signing glue (the
   family money-path pattern; the setWallet-reemission rule notes ordpool keeps its own page
   dedupe). Marked, not merged, so each flow stays independently auditable. */
/** What the form inscribes: one file, several files in one commit, or a delegate. */
export type InscribeFormMode = 'file' | 'batch' | 'delegate';

@Component({
  selector: 'app-inscribe-mint',
  templateUrl: './inscribe-mint.component.html',
  styleUrls: ['./inscribe-mint.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class InscribeMintComponent implements OnInit {

  walletService = inject(WalletService);
  private cat21 = inject(Cat21Service);
  private psbtExportPrompt = inject(PsbtExportPromptService);
  private runeResolver = inject(RuneEtchingResolverService);
  private scanner = inject(UtxoContentScanner);
  /** The orchestrator's `ContentScanPort`: the same scanner instance in the app (see `fundingContentScan`). */
  private fundingScan = inject(fundingContentScan);
  private config = inject(cat21Config);
  private network = inject(bitcoinNetwork);
  cd = inject(ChangeDetectorRef);
  seoService = inject(SeoService);
  private destroyRef = inject(DestroyRef);

  /**
   * Our electrs, behind the service that stores the signed pair before it is
   * sent. The orchestrator sends commit and reveal through it as one package,
   * and {@link resendReveal} sends a kept reveal through the same transport.
   */
  readonly history = inject(WalletHistoryService);
  private transport = this.history.transport;
  private openSends = inject(OpenSendsService);

  /**
   * The framework-agnostic inscribe orchestrator (a plain SDK class, constructed
   * here, not an Angular `@Injectable`). The staying Angular/SDK services are
   * wired in as its ports (getUtxos → Cat21Service, scan → `fundingContentScan`, the root `UtxoContentScanner`
   * (fail-closed `ContentScanPort`, shares the UI's scan cache), transport →
   * {@link transport}, which dry-runs and submits commit and reveal as one
   * package).
   * Signing is wired internally by the orchestrator from the connected wallet.
   */
  private orchestrator = new InscribeMintOrchestrator({
    openSends: this.openSends.sends,
    getUtxos: (addr) => firstValueFrom(this.cat21.getUtxos(addr)),
    scan: this.fundingScan,
    // What sits on the coins an inscription spends for its own sake (sat
    // source, satpoint, padding), from the same scanner the funding scan uses.
    catUtxoContent: inject(UtxoContentScanner),
    transport: this.transport,
    network: this.network,
    // Derive the wallet topology from the connected wallet. A coin whose scan
    // NAMED its assets then produces a NOTICE on a separate-payment-address
    // wallet and a blocking WARNING on a one-address wallet; a coin whose
    // assets are unnamed or whose scan failed blocks on every topology. Same
    // 'derive' the other SDK consumers pass; omitting it keeps the
    // always-block default.
    fundingTopology: 'derive',
    // Resolves a batch's parentIds to their current outpoints (snapshot.parents).
    ordBaseUrl: environment.ordBaseUrls[0],
  });

  /** Orchestrator snapshot bridged to a signal; every state change re-renders. */
  private snap = signal<InscribeSnapshot>(this.orchestrator.getSnapshot());

  // The snapshot's simulation rows bridged to a hot BehaviorSubject so
  // paymentOutputs$ can combineLatest them with the scanner's states$ (both
  // synchronous). Fed from the same subscribe binding below, guarded so only a
  // real recompute (a new array) re-pushes, otherwise the funding tap's
  // setSelectedUtxo re-emit would feed back and loop.
  private simulationsSubject = new BehaviorSubject<InscribeUtxoSimulation[]>(this.orchestrator.getSnapshot().simulations);

  /**
   * True from a change of fee rate, content, batch or pick until the
   * orchestrator's recompute for it lands (the SDK's `previewUpToDate`). The
   * preview and its coin belong to the last finished recompute, so the button
   * waits, and mint() refuses on its own in that window.
   */
  readonly repricing = computed(() => !this.snap().previewUpToDate);

  /** What the inscription moves off the coins it spends for its own sake, one request per checkbox. */
  readonly consentRequests = computed(() => this.snap().assetConsentRequests);

  /**
   * A picker row's content lines, the chosen sat's own line among them,
   * without the lines its warning repeats (same text and link): the row names
   * the sat first, then what goes along with it, each once.
   */
  rareSatOwnLines(row: SatPickerRow<unknown>): SatPickerRow<unknown>['contentLines'] {
    const warned = row.warning?.lines ?? [];
    return row.contentLines.filter((line) => !warned.some((w) => w.text === line.text && w.href === line.href));
  }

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

  /** What the inscription's new sat already carries that stays the wallet's own: information, never a gate. */
  readonly landingInfo = computed(() => this.snap().landingInfoDetails);

  /** The ticked confirmations from the asset-consent block, handed to the SDK, which re-decides. */
  onAssetConsents(consents: AssetConsent[]): void {
    this.orchestrator.setAssetConsents(consents);
  }

  constructor() {
    const unsubscribe = this.orchestrator.subscribe((s) => {
      this.snap.set(s);
      if (s.simulations !== this.simulationsSubject.value) {
        this.simulationsSubject.next(s.simulations);
      }
      this.cd.markForCheck();
    });
    this.destroyRef.onDestroy(unsubscribe);
    // The box goes as soon as its reveal is out, or needs nobody any more, also when a lookup found that and not its button.
    effect(() => {
      const boxed = this.revealPending() ?? this.takenUp();
      const state = this.revealResendState();
      if (boxed && (state === 'idle' || state === 'failed') && !this.history.stranded().some((s) => s.revealTxId === boxed.revealTxId)) { this.closeRevealBox(); }
    });
    effect(() => this.openSends.toldByForm.set({ sentence: this.mintError(), boxed: this.boxedReveal()?.commitTxId ?? null }));
    this.destroyRef.onDestroy(() => this.openSends.toldByForm.set(null));

    // Re-read the funding set while WAITING for funds, so the CTA enables when
    // they arrive without a manual reload. The orchestrator reads its UTXO set
    // once, on connect, so a page connected while a funding tx is unconfirmed
    // sits disabled forever otherwise, and no fee change fixes it. Gated on
    // `hasContent` because the inscribe funding requirement is derived from the
    // content, so `insufficient` only means "waiting for funds" once a file is
    // set; and bounded, only hitting electrs while insufficient and going quiet
    // the moment a covering coin appears. refreshUtxos is a no-op with no wallet
    // and preserves the fee rate + expert pick.
    backoffTicks(FUNDING_REFRESH_POLLS).pipe(
      filter(() => this.hasContent && this.fundingStatus() === 'insufficient'),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => { void this.orchestrator.refreshUtxos(); });
  }

  /** ord review base for inscription/rune links (dev/regtest/prod aligned). */
  readonly ordReviewBase = this.config.ordApiUrl;

  readonly autoScanThreshold = AUTO_SCAN_MAX_VALUE_SAT;
  readonly postageSats = INSCRIBE_POSTAGE_SATS;

  /** Change returned to the payment address (0 when folded into fee below dust,
   *  or when the coin can't fund the inscription at all). Only meaningful on an
   *  available row; the template reads it inside the `simulation as sim` guard. */
  changeSats(row: ViableInscribeSimulation): number {
    if (!row.simulation) { return 0; }
    return Math.max(0, row.paymentOutput.value - row.simulation.fundingRequirementSats);
  }

  /** Total coins the wallet has (all simulation rows). The picker caps how many
   *  it renders, so the template states "Showing N of {{ totalCoinCount() }}"
   *  when it truncates: a silent cut reads as coins gone missing (FAMILY_UX). */
  totalCoinCount(): number {
    return this.snap().simulations.length;
  }

  /**
   * When this coin's would-be COMMIT change fell below the dust floor, the sats
   * folded into the miner fee instead of returning as change; null when the
   * commit emits change (`commitAbsorbedSubDustSats === 0`). Read straight off
   * the per-row simulation, so it exists only on a viable row, whose
   * simulation is non-null. A positive value is the FAMILY_UX over-pay signal, symmetric with
   * the mint page. Only the commit has this: the reveal's fee is reserved in the
   * commit output, not funded by a coin whose change could fall below dust.
   */

  recommendedFees$ = inject(StateService).recommendedFees$;
  /** The live fiat rate, or null; without one the form shows sats alone. */
  readonly fiatRate$ = fiatRate$(inject(StateService));
  private readonly liveRate = toSignal(this.fiatRate$, { initialValue: null });

  /** The snapshot's sentence for the person, each amount in it with its value at the live rate; null when there is nothing to say. */
  private readonly userMessage = computed(() => {
    const { userMessage, userMessageParts } = this.snap();
    return userMessageParts.length ? sentenceWithFiat(userMessageParts, this.liveRate()) : userMessage;
  });

  private readonly coinList = new CoinListState(() => this.fundingCta().kind === 'warning');
  readonly coinListOpen = this.coinList.open;
  readonly showCoinList = this.coinList.shown;
  toggleCoinList(): void { this.coinList.toggle(); }
  openCoinList(): void { this.coinList.show(); }
  connectedWallet$ = this.walletService.connectedWallet$;

  // ---- File state ---------------------------------------------------------

  pickedFile: PickedFile | null = null;
  fileError = '';
  isDragging = false;

  // ---- UTXO picker (cloned from cat21-mint) -------------------------------

  paymentOutputs$ = combineLatest([
    this.simulationsSubject,
    this.scanner.states$,
  ]).pipe(
    map(([rows, scanMap]): ViableInscribeSimulation[] => {
      // Show coins, tagging whether each can fund the inscription at the current
      // rate rather than hiding the ones that can't (FAMILY_UX show-the-row).
      // Every covering coin leads, because the recommendation is ord's best fit
      // (the SMALLEST covering coin) and the picker must show it and let the
      // reader pick any coin they could spend; a SHORT tail of the largest
      // not-yet-covering coins (up to 3) trails as dimmed "can't fund at this
      // rate" rows, enough to show the fee rate is the lever without turning a
      // wallet of dust into a wall. All covering coins outvalue every unavailable
      // one, so this stays globally value-sorted.
      const isAvailable = (r: InscribeUtxoSimulation) => !r.insufficient && r.simulation !== null;
      const sorted = [...(rows as InscribeUtxoSimulation[])].sort((a, b) => b.utxo.value - a.utxo.value);
      const shown = [
        ...sorted.filter(isAvailable),
        ...sorted.filter((r) => !isAvailable(r)).slice(0, 3),
      ];
      return shown.map((r): ViableInscribeSimulation => {
        const outpoint = `${r.utxo.txid}:${r.utxo.vout}`;
        const scan = scanMap.get(outpoint) ?? { kind: 'not-scanned' };
        return { simulation: r.simulation, paymentOutput: r.utxo, scan, bucket: bucketOf(scan), available: isAvailable(r) };
      });
    }),
    tap((rows) => {
      // Only scan the coins the user could actually pick (available); scanning an
      // unspendable coin for asset safety is wasted ord traffic.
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
      // still funds the inscription is the SDK's answer (droppedSelection),
      // never a re-check of these rows: the pick reaches the orchestrator once,
      // from selectPaymentOutput, and its recompute decides.
      this.shownRows = rows;
      this.cd.markForCheck();
    }),
    // Two async pipes in the template consume this (the row count + the *ngFor).
    // Without shareReplay each opens its own subscription and the tap side
    // effects (autoScan, setSelectedUtxo, detectChanges) run twice
    // per emission. Matches cat21-mint's paymentOutputs$.
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** The picker rows of the last emission. */
  private shownRows: ViableInscribeSimulation[] = [];

  /**
   * The outpoint of the coin the user picked, while the SDK still spends it.
   * `selectedUtxo` records what was asked for; `droppedSelection` says the SDK
   * replaced it (the coin is gone, or no longer covers at this rate). Null
   * without a pick and after a drop, so "you picked this coin" never stays on
   * a coin the inscription will not spend.
   */
  private pickedOutpoint = computed(() => {
    const s = this.snap();
    return s.selectedUtxo && s.droppedSelection === null ? outpointKey(s.selectedUtxo) : null;
  });

  /**
   * The picker row of the user's pick while the SDK still spends it, else
   * undefined, and the orchestrator's safe auto-recommendation funds the
   * inscription.
   */
  get selectedPaymentOutput(): ViableInscribeSimulation | undefined {
    const picked = this.pickedOutpoint();
    return picked === null ? undefined : this.shownRows.find((r) => outpointKey(r.paymentOutput) === picked);
  }

  /**
   * The user's pick the SDK replaced, with the reason (`gone`: no longer in
   * the wallet; `below-requirement`: no longer covers at this rate), or null.
   * Rendered beside {@link resolvedFundingCoin}, so the user sees which coin
   * they chose, why it no longer funds the inscription and which coin will.
   */
  readonly droppedSelection = computed(() => this.snap().droppedSelection);

  /** The coin the inscription WILL spend (the SDK's `resolvedFundingUtxo`), or null. */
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
   * The assets on the funding coin the inscription WILL spend, or undefined
   * when it is clean. Read off the SDK's `resolvedFundingUtxo`, which carries
   * its scan bucket and named assets, so an explicit pick shows its own assets
   * and never the recommended coin's.
   */
  private resolvedPickAssets = computed<UtxoAssetDetail | undefined>(
    () => this.snap().resolvedFundingUtxo?.assets ?? undefined,
  );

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
    | { kind: 'blocked'; message: ToldSentence | null }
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
      // Nothing resolves: an input the inscription spends for its own sake was
      // refused (a sat source or parent coin that carries more), or the last
      // recompute failed. The SDK's sentence says which; the button stays off.
      case null: {
        const refusal = this.snap().actionInputRefusal;
        const text = refusal ? refusal.userMessage : this.userMessage();
        return { kind: 'blocked', message: text === null ? null : { text, counts: (refusal ?? this.snap()).userMessageCounts } };
      }
    }
    const _exhaustive: never = status;
    return _exhaustive;
  });

  /** The inscription is fundable when a clean coin auto-covers (`ready`) or a coin
   *  with named assets covers on a separate-address wallet (`notice`: CTA stays
   *  ENABLED with the notice shown before the click). `warning` (`expert-required`,
   *  for any of its three causes), `insufficient` and `scanning` leave it
   *  unfundable until the user acts in the picker. Derived from {@link fundingCta}
   *  so the button can't enable while the notice says otherwise. */
  readonly hasFundingSource = computed(() => {
    const kind = this.fundingCta().kind;
    return kind === 'ready' || kind === 'notice';
  });

  /**
   * True while the coin that would pay is refused for what sits on the sat
   * the new output lands on. The rows stay, so the person can confirm it or
   * choose another coin.
   */
  readonly fundingRefused = computed(() => this.snap().actionInputRefusal?.role === 'funding');

  /** The SDK's sentence while nothing resolves (`blocked`), or null. */
  readonly blockedReason = computed(() => {
    const cta = this.fundingCta();
    // A refusal the person can lift has its own voice: the checkboxes with
    // the SDK's statements stand before the button, which waits for them.
    if (this.consentRequests().length) { return null; }
    return cta.kind === 'blocked' ? cta.message : null;
  });

  /** What is missing when no coin pays: the SDK's sentence with the amount and the address, or null. */
  readonly insufficientFunds = computed(() => this.snap().insufficientFunds);

  /** Why the `warning` state blocks (`ExpertRequiredCause`); only `unknown-content` offers another scan. Null outside the `warning` state. */
  readonly warningCause = computed(() => {
    const cta = this.fundingCta();
    return cta.kind === 'warning' ? cta.cause : null;
  });

  // ---- State-machine projections ------------------------------------------

  private state = computed(() => this.snap().state);
  readonly utxoLoading = computed(() => this.state() === 'loading-utxos');
  /** The lists behind every count in the snapshot's `userMessage`, shown next to the error that prints it. */
  readonly errorCounts = computed(() => this.snap().userMessageCounts);
  // Error text is the person-facing snapshot.userMessage, which the SDK keeps
  // self-covering (never null on a failure, repeating the developer string
  // when there is no friendlier wording), so no fallback is needed.
  readonly utxoError = computed(() =>
    this.state() === 'error' && !this.snap().successResult && !this.mintAttempted
      ? this.userMessage() ?? ''
      : '',
  );
  readonly mintLoading = computed(() => this.state() === 'minting');
  readonly watchOnly = KnownOrdinalWalletType.xpub;
  /** The wallet has signed and the result is on its way: it can no longer be cancelled there. */
  readonly isSigned = computed(() => this.snap().isSigned);
  /** The SDK's sentence while the wallet that was asked is gone and its answer still open. */
  readonly requestLeftOpen = computed(() => this.snap().requestLeftOpen);

  /** "Stop waiting": a signature that still arrives sends nothing. */
  stopWaiting(): void {
    this.orchestrator.abandonSignature();
  }

  readonly mintSuccess = computed(() =>
    this.state() === 'success' ? this.snap().successResult : null,
  );
  readonly mintError = computed(() =>
    this.state() === 'error' && this.mintAttempted
      ? this.userMessage() ?? ''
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
    return !!this.mintError() && !this.takesClick() && shown.failureCode !== 'wallet-not-connected' && failureOutlivesWallet(shown);
  });

  /**
   * The inscribes of exactly this content that may still go through. The button
   * waits for the checkbox, and a tick holds only for the ones it stood beside.
   */
  readonly openInscribes = computed(() => this.snap().openInscribes);
  private readonly repeatTickedFor = signal('');
  readonly repeatConfirmed = computed(() => this.repeatTickedFor() === this.openInscribes().join());
  readonly repeatWarning = computed(() => (this.openInscribes().length ? REPEAT_INSCRIBE[(this.snap().batch?.inscriptions.length ?? 1) > 1 ? 'files' : 'file'] : null));

  tickRepeat(ticked: boolean): void {
    this.repeatTickedFor.set(ticked ? this.openInscribes().join() : '');
  }

  /** The SDK's advice not to raise the fee of the first transaction, null once that is in a block. */
  readonly feeWarning = computed(() => this.snap().feeWarning);
  /** The same for the pair in the box. */
  readonly boxedFeeWarning = computed(() => this.openSends.feeWarningOf(this.boxedReveal()?.commitTxId ?? null));

  /** The reveals only this page holds, without those the list at the top of the page offers for copying. */
  readonly unsavedHere = computed(() => this.history.unsaved().filter((r) => !this.openSends.shown().some((e) => e.second?.txid === r.txid)));

  private mintAttempted = false;
  mintGateError = '';

  /**
   * The commit may be out and paid for while its reveal is not: the SDK sent
   * the pair, retried the reveal and gave up. Kept until the reveal is in a
   * mempool, so the reader sends this exact signed reveal again. A fresh
   * inscribe attempt would pay for a second commit with a new ephemeral key and
   * strand this commit's output, which only this reveal can spend.
   */
  readonly revealPending = signal<InscribeRevealPendingError | null>(null);
  /** A reveal kept from an earlier visit that this page is sending or has sent. */
  private readonly takenUp = signal<RevealToSend | null>(null);
  /** A reveal kept from an earlier visit; one that failed on this page has its box at the button. */
  readonly keptReveal = computed(() => this.revealPending() ? null : this.takenUp() ?? this.history.stranded()[0] ?? null);
  /** The reveal in the box, wherever on the page that stands. */
  readonly boxedReveal = computed((): RevealToSend | null => this.revealPending() ?? this.keptReveal());
  /** Whether this browser holds the shown reveal. */
  readonly revealIsHeld = computed(() => {
    const shown = this.boxedReveal();
    return shown !== null && this.history.held().has(shown.revealTxId);
  });
  readonly revealResendState = signal<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  readonly revealResendError = signal<string | null>(null);

  /**
   * Why the last click was refused: the picked funding coin is gone or no
   * longer covers, so the SDK stopped before signing instead of spending a coin
   * the reader never confirmed. In its own signal because the snapshot's error
   * is cleared by the UTXO re-read the refusal starts, while the reader still
   * needs to see why the panel changed.
   */
  readonly fundingReconfirm = signal<CoinSentenceParts | null>(null);

  form = new FormGroup({
    // Nullable on purpose: the fee input is a text field (see feeRateDisplay /
    // onFeeRateInput), and empty or non-numeric entry sets the control to null
    // so `required` fires. Never NaN, which would slip past min/max.
    feeRate: new FormControl<number | null>(1, {
      // min = the SDK's BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE (Bitcoin Core's
      // default -minrelaytxfee; the constant's doc carries the sourced value +
      // version). A lower rate won't relay on a default-config node. max 1000
      // matches the SDK gate's maxFeeRatePerVbyte and rejects a non-finite
      // Infinity (from a `1e999` input) so the form goes invalid and the mint
      // button disables instead of estimating "Infinity".
      validators: [Validators.required, Validators.min(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE), Validators.max(FEE_RATE_INPUT_MAX_SAT_PER_VBYTE)],
    }),
    // Prefilled watermark so we can measure how many inscriptions came
    // through ordpool; the user can clear it. Empty → no note tag.
    note: new FormControl('ordpool.space', { nonNullable: true }),
    // The inscription's title (ord's --title), shown by ord under the number.
    // Empty → no title.
    title: new FormControl('', { nonNullable: true }),
    // Metaprotocol identifier (ord tag 7, UTF-8), e.g. a protocol name the
    // inscription participates in. Empty → no metaprotocol tag.
    metaprotocol: new FormControl('', { nonNullable: true }),
    // The inscription output's value in sats (ord's --postage). Default 546
    // (INSCRIBE_POSTAGE_SATS). Min 546 keeps the output above the p2tr dust
    // floor; useful direction is up (a chunkier inscription UTXO).
    // Null while the field holds anything but a whole number (onPostageInput).
    postage: new FormControl<number | null>(INSCRIBE_POSTAGE_SATS, {
      validators: [Validators.required, Validators.min(INSCRIBE_POSTAGE_SATS), Validators.max(1_000_000)],
    }),
    // The commit tx's own fee rate (ord's --commit-fee-rate). Null → the commit
    // pays the same rate as the reveal (the fee-rate field). Same relay floor.
    commitFeeRate: new FormControl<number | null>(null, {
      validators: [Validators.min(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE), Validators.max(FEE_RATE_INPUT_MAX_SAT_PER_VBYTE)],
    }),
  });
  cfeeRate = this.form.controls.feeRate;
  noteControl = this.form.controls.note;
  titleControl = this.form.controls.title;
  metaprotocolControl = this.form.controls.metaprotocol;
  postageControl = this.form.controls.postage;
  /** The postage field's text, exactly as typed. */
  postageDisplay = String(INSCRIBE_POSTAGE_SATS);
  commitFeeRateControl = this.form.controls.commitFeeRate;

  /**
   * The fee input's DISPLAYED string. The input is `type="text"` rather than
   * `type="number"` so its separator is always a dot, matching the fee presets,
   * instead of the browser locale's (a German browser renders type=number 0.2
   * as "0,2" while the presets stay "0.2"). Holds the raw keystrokes so entry
   * is never snapped mid-typing; {@link onFeeRateInput} coerces it to the
   * numeric control value.
   */
  feeRateDisplay = '1';

  // ---- Compression (content_encoding tag) ---------------------------------
  // assessCompression tries the available codecs and reports the smallest:
  // brotli (via the brotli wasm this component passes) and native gzip, the two
  // in INSCRIPTION_CONTENT_ENCODINGS. activeContentEncoding emits whichever won
  // ('br' or 'gzip') as the content_encoding tag. It never decides for us: we
  // default the toggle ON iff `worthIt`; the user can override. ord serves the
  // content_encoding tag through as the HTTP header, so the browser decodes it
  // on the way out.
  compression: CompressionAssessment | null = null;
  compressEnabled = false;

  // ---- Metadata (ord tag 5, CBOR) -----------------------------------------
  // Two authoring modes: a flat key-value editor, or a raw JSON textarea for
  // anything nested. Both feed one deterministic-CBOR encode; the bytes ride
  // along on setContent. Empty input emits no tag.
  metadataMode: 'kv' | 'json' = 'kv';
  metadataRows: { key: string; value: string }[] = [];
  metadataJson = '';
  metadataError = '';        // invalid JSON or un-encodable value (blocks mint)
  metadataModeHint = '';     // transient note when a JSON->KV switch is refused
  metadataBytes: Uint8Array | null = null;   // encoded CBOR, null when empty

  // ---- Traits (ord properties tag 17, ordered name/value pairs) ------------
  // Ordered [name, value] pairs in the creator's order, exactly as ord renders
  // them. The row order is the on-chain order. Values are strings here (the
  // common case); empty-named rows are dropped on the way to the orchestrator.
  // ord rejects a duplicate name (it drops the whole properties field), so the
  // editor flags a duplicate before the mint does.
  traitRows: { name: string; value: string }[] = [];

  // ---- Gallery (ord --gallery, tag 17 properties) --------------------------
  // Ordered list of inscription ids this inscription is a gallery of, in the
  // creator's order (the on-chain order). Each id is checked for existence
  // against our ord instance, because ord refuses to inscribe a gallery that
  // points at an inscription its index does not have. 'missing'/'invalid'
  // surface as a per-row error; 'unknown' (a failed lookup) never does.
  galleryRows: { id: string }[] = [];
  private galleryExistence = new Map<string, InscriptionExistence>();
  private galleryCheck$ = new Subject<void>();

  // ---- Rare-sat targeting (ord --sat / --satpoint) -------------------------
  // Post-connect only: scan the ordinals address's coins for a notable sat and
  // let the user inscribe onto it instead of a fresh common sat. The scan is
  // one ord /output lookup per coin (needs a sat index), so it is lazy (a
  // button), not automatic. 'unknown' rows (a failed lookup) are kept distinct
  // from scanned-but-common: only the latter means "no rare sat here".
  rareSatRows: SatPickerRow<TxnOutput>[] | null = null;
  rareSatLoading = false;
  rareSatError = '';
  selectedRareSat: SatPickerRow<TxnOutput> | null = null;
  /** Set from a failed inscribeSatSourceFromRow (e.g. a wrong-key mismatch). */
  rareSatTargetError = '';
  /** The satTarget the picked rare sat produces, threaded onto the content. */
  private satTarget: InscribeSatTarget | undefined;
  /** The connected wallet, for the ordinals public key the sat-source derivation needs. */
  private currentWallet: WalletInfo | null = null;

  // ---- Mode: inscribe a file, or delegate to an existing inscription -------
  // A delegate inscription carries an EMPTY body and a tag-11 pointer to
  // another inscription's id; ord renders the target's content. Note +
  // metadata still apply; compression + the dropzone do not.
  inscribeMode: 'file' | 'delegate' = 'file';
  delegateId = '';
  delegateIdError = '';

  // ---- Batch mode: inscribe several files in one commit --------------------
  // Additive to the single flow (default off). A batch is N file inscriptions
  // built into one commit + reveal (ord's batch, `separate-outputs`: each lands
  // at its own output on the ordinals address). The shared fee rate, postage,
  // and commit-fee apply to the whole batch; per-entry title/traits are a
  // later refinement. With no parents this signs once, like a single inscribe.
  batchMode = false;
  batchFiles: BatchEntry[] = [];
  batchError = '';
  // Parent inscriptions the whole batch is a child of (ord's --parent). The
  // orchestrator resolves each id to its current outpoint and the reveal spends
  // + hands it back; that makes the wallet sign twice (commit, then the parent
  // inputs), reported on snapshot.signing.
  batchParentRows: { id: string }[] = [];

  ngOnInit(): void {
    this.seoService.setTitle('Inscribe a file');
    this.seoService.setDescription('Inscribe any file onto Bitcoin directly from your own wallet. No service fee, non-custodial, and every inscription mints two free CAT-21 cats.');

    // The first recommendation offers the fee field its first value (feeSeed).
    this.recommendedFees$.pipe(take(1)).subscribe(({ fastestFee }) => this.feeSeed.offer(shownFeeRate(fastestFee)));

    this.cfeeRate.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((rate) => {
      if (rate && rate > 0) {
        this.orchestrator.setFeeRate(rate);
      }
    });

    // Editing the note re-synths the tag on the pending content.
    this.noteControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.syncContent();
    });

    // Editing the title re-synths the tag-17 properties.
    this.titleControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.syncContent();
    });

    // Metaprotocol / postage / commit-fee-rate all change the on-chain shape or
    // cost, so each re-synths the content and refreshes the estimate.
    const advancedCtrls: AbstractControl[] = [this.metaprotocolControl, this.postageControl, this.commitFeeRateControl];
    for (const ctrl of advancedCtrls) {
      ctrl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
        this.syncContent();
      });
    }

    // Debounced gallery existence check: a burst of keystrokes collapses into
    // one lookup against our ord instance once the user pauses typing.
    this.galleryCheck$.pipe(debounceTime(400), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      void this.checkGalleryExistence();
    });

    // Wipe the scanner cache when one wallet swaps out for another.
    // takeUntilDestroyed: connectedWallet$ is the root WalletService's
    // never-completing BehaviorSubject, so without teardown each visit to this
    // routed component leaks the instance (and its captured file bytes).
    // The raw BehaviorSubject replays the SAME wallet identity on every
    // onAccountChange (Xverse and cat21wallet fire that repeatedly on regtest
    // and on chain-changes); setWallet unconditionally drops the orchestrator
    // to 'loading-utxos' and refetches, which tears the Inscribe button out of
    // the DOM for a frame and swallows an in-flight click. Dedupe on the full
    // identity tuple so only a real wallet change reaches setWallet.
    let lastWalletKey: string | null = null;
    let lastWalletAddress: string | null = null;
    this.connectedWallet$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((w) => {
      const key = w
        ? `${w.type}|${w.ordinalsAddress}|${w.paymentAddress}|${w.paymentPublicKey}|${w.ordinalsPublicKey}`
        : null;
      if (key === lastWalletKey) return;
      lastWalletKey = key;

      this.currentWallet = w ?? null;
      void this.orchestrator.setWallet(
        w
          ? {
              type: w.type,
              ordinalsAddress: w.ordinalsAddress,
              paymentAddress: w.paymentAddress,
              paymentPublicKey: w.paymentPublicKey,
              // Needed to derive the key the reveal signs a resolved parent's
              // input with (batch parentIds). Harmless for non-parent flows.
              ordinalsPublicKey: w.ordinalsPublicKey,
            }
          : null,
      );
      const addr = w?.ordinalsAddress ?? null;
      if (lastWalletAddress !== null && addr !== lastWalletAddress) {
        this.scanner.reset();
        // A rare-sat pick belongs to the wallet that owns the sat; drop it when
        // the wallet changes so a stale sat never rides onto a new wallet's tx.
        this.dropRareSats();
        this.syncContent();
      }
      lastWalletAddress = addr;
    });
  }

  // ---- File drop ----------------------------------------------------------

  onDragOver(ev: DragEvent): void {
    ev.preventDefault();
    if (!this.isDragging) {
      this.isDragging = true;
      this.cd.markForCheck();
    }
  }

  onDragLeave(ev: DragEvent): void {
    ev.preventDefault();
    this.isDragging = false;
    this.cd.markForCheck();
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.isDragging = false;
    const file = ev.dataTransfer?.files?.[0];
    // A disabled fieldset does not stop a drop.
    if (file && !this.mintLoading()) {this.handleFile(file);}
  }

  onPick(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {this.handleFile(file);}
    input.value = '';
  }

  clearFile(): void {
    this.dropFile();
    this.fileError = '';
    this.resetMetadata();
    // The Advanced options are hidden while no file is picked, so without this
    // they would reappear on the NEXT file still carrying this file's traits,
    // gallery, postage and rare-sat pick.
    this.resetAdvancedOptions();
    this.orchestrator.setContent(null);
    this.cd.markForCheck();
  }

  // ---- Batch mode ---------------------------------------------------------
  /** Switch between the single inscribe flow and the multi-file batch flow. */
  toggleBatchMode(on: boolean): void {
    if (on === this.batchMode) { return; }
    this.batchMode = on;
    this.batchError = '';
    this.mintGateError = '';
    // A file or batch file still being read belongs to the side being left.
    this.endFileRead();
    this.endBatchReads();
    if (on) {
      // Entering batch: drop any pending single content so only the batch mints.
      this.orchestrator.setContent(null);
    } else {
      this.batchFiles = [];
      this.batchParentRows = [];
      this.orchestrator.setBatch(null);
    }
    this.syncContent();
    this.cd.markForCheck();
  }

  onBatchPick(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    void this.addBatchFiles(files);
    input.value = '';
  }

  onBatchDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.isDragging = false;
    if (this.mintLoading()) { return; }
    const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
    void this.addBatchFiles(files);
  }

  /** Counts the times the batch was emptied: files still being read then are not added. */
  private batchChoice = 0;
  /** How many choices of batch files are being read, for the note in the dropzone. */
  readingBatches = 0;

  private endBatchReads(): void {
    this.batchChoice++;
    this.readingBatches = 0;
  }

  /**
   * Read + validate dropped/picked files and append the good ones to the batch.
   * All are read first and appended in one step, so the list shown is always
   * the batch that would be inscribed.
   */
  private async addBatchFiles(files: File[]): Promise<void> {
    this.batchError = '';
    const choice = this.batchChoice;
    this.readingBatches++;
    this.cd.markForCheck();
    const read = await Promise.all(files.map(async (file) => ({
      file,
      bytes: await file.arrayBuffer().then((b) => new Uint8Array(b), () => null),
    })));
    if (choice !== this.batchChoice) { return; }
    this.readingBatches--;
    for (const { file, bytes } of read) {
      if (!bytes) {
        this.batchError = `Skipped ${file.name}: could not read it.`;
        continue;
      }
      const contentType = detectMimeType(bytes) ?? (file.type || 'application/octet-stream');
      if (BLOCKED_CONTENT_TYPES.includes(contentType.toLowerCase().split(';')[0].trim())) {
        this.batchError = `Skipped ${file.name}: JavaScript files can’t be inscribed here.`;
        continue;
      }
      // The SDK's cap for all files together (a batch is one reveal); the
      // batch gate checks the same cap again before anything is built.
      if (this.batchTotalBytes + bytes.length > DEFAULT_MAX_BATCH_CONTENT_BYTES) {
        this.batchError = `Skipped ${file.name}: all files together may be at most ${DEFAULT_MAX_BATCH_CONTENT_BYTES / 1000} KB.`;
        continue;
      }
      this.batchFiles = [...this.batchFiles, { name: file.name, bytes, contentType, sizeBytes: bytes.length, title: '', destination: '' }];
    }
    this.syncContent();
    this.cd.markForCheck();
  }

  removeBatchFile(index: number): void {
    this.batchFiles = this.batchFiles.filter((_, i) => i !== index);
    this.syncContent();
    this.cd.markForCheck();
  }

  /** Set one entry's per-inscription title. */
  setBatchEntryTitle(index: number, title: string): void {
    this.batchFiles = this.batchFiles.map((e, i) => i === index ? { ...e, title } : e);
    this.syncContent();
    this.cd.markForCheck();
  }

  /** Set one entry's destination address (empty = the shared recipient). */
  setBatchEntryDestination(index: number, destination: string): void {
    this.batchFiles = this.batchFiles.map((e, i) => i === index ? { ...e, destination } : e);
    this.syncContent();
    this.cd.markForCheck();
  }

  /** A destination that is set but not a plausible bitcoin address (blocks mint). */
  batchEntryDestinationInvalid(destination: string): boolean {
    const d = destination.trim();
    if (!d) { return false; }
    // Instant shape feedback only, across ANY network (bech32 bc1/tb1/bcrt1 with
    // the bech32 data charset, no 1/b/i/o; or legacy base58, no 0/O/I/l). The
    // authoritative address + network + self-send check runs in the per-entry
    // gate (validateInscribeOperation) at mint time, which also verifies the
    // checksum this cannot.
    const bech32 = /^(bc|tb|bcrt)1[ac-hj-np-z02-9]{25,}$/;
    const legacy = /^[123mn][a-km-zA-HJ-NP-Z1-9]{25,}$/;
    return !bech32.test(d) && !legacy.test(d);
  }

  /** `true` while any batch entry has an invalid destination (blocks mint). */
  get batchInvalid(): boolean {
    return this.batchMode && this.batchFiles.some((e) => this.batchEntryDestinationInvalid(e.destination));
  }

  clearBatch(): void {
    this.endBatchReads();
    this.batchFiles = [];
    this.batchParentRows = [];
    this.batchError = '';
    this.orchestrator.setBatch(null);
    this.cd.markForCheck();
  }

  /** Total on-chain body bytes across the batch (for the size readout). */
  get batchTotalBytes(): number {
    return this.batchFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
  }

  /** Build the batch (separate-outputs) and hand it to the orchestrator. */
  private syncBatch(): void {
    const postage = this.postageControl.value;
    const commitFee = this.commitFeeRateControl.value;
    if (!this.batchFiles.length) { this.orchestrator.setBatch(null); return; }
    const batch: InscribeBatchContent = {
      mode: 'separate-outputs',
      inscriptions: this.batchFiles.map((f) => ({
        source: { kind: 'file' as const, body: f.bytes, contentType: f.contentType },
        ...(f.title.trim() ? { title: f.title.trim() } : {}),
        ...(f.destination.trim() ? { destination: f.destination.trim() } : {}),
      })),
      ...(postage && postage !== INSCRIBE_POSTAGE_SATS ? { postageSats: postage } : {}),
      ...(commitFee && commitFee > 0 ? { commitFeeRatePerVbyte: commitFee } : {}),
      ...(this.buildBatchParentIds().length ? { parentIds: this.buildBatchParentIds() } : {}),
    };
    this.orchestrator.setBatch(batch);
  }

  // ---- Batch parents editor ------------------------------------------------
  addBatchParentRow(): void {
    this.batchParentRows = [...this.batchParentRows, { id: '' }];
    this.cd.markForCheck();
  }

  removeBatchParentRow(index: number): void {
    this.batchParentRows = this.batchParentRows.filter((_, i) => i !== index);
    this.syncContent();
    this.cd.markForCheck();
  }

  onBatchParentIdChange(index: number, id: string): void {
    this.batchParentRows = this.batchParentRows.map((r, i) => i === index ? { id } : r);
    this.syncContent();
    this.cd.markForCheck();
  }

  /** Well-formed parent inscription ids, in order. Malformed rows are dropped
   *  (flagged in the template); the orchestrator resolves the rest. */
  private buildBatchParentIds(): string[] {
    return this.batchParentRows
      .map((r) => r.id.trim())
      .filter((id) => this.isValidInscriptionId(id));
  }

  /** `true` while any non-empty parent row is malformed (blocks the mint). */
  get batchParentsInvalid(): boolean {
    return this.batchParentRows.some((r) => this.batchParentIdInvalid(r.id));
  }

  /** A parent row that is non-empty but not a well-formed inscription id (for the template). */
  batchParentIdInvalid(id: string): boolean {
    const t = id.trim();
    return t.length > 0 && !this.isValidInscriptionId(t);
  }

  /** The parents the orchestrator resolved a batch's parentIds to, for display. */
  readonly resolvedParents = computed(() => this.snap().parents);

  /** The current signing step (commit / parent-inputs), while the wallet signs. */
  readonly signingStep = computed(() => this.snap().signing);

  /**
   * The minting-button text. With a two-signature batch (parents) the SDK
   * reports the step on snapshot.signing, advancing to 2/2 when the commit
   * broadcast resolves, so this lights up on every wallet type.
   */
  readonly signingMessage = computed(() => {
    if (this.isSigned()) { return 'Sending…'; }
    const s = this.snap().signing;
    if (!s || s.of <= 1) { return 'Confirm in your wallet…'; }
    const what: Record<string, string> = {
      'commit': 'the funding',
      'parent-inputs': 'the parent inputs',
      'satpoint-inputs': 'the sat inputs',
      'parent-and-satpoint-inputs': 'the parent and sat inputs',
    };
    return `Signature ${s.step} of ${s.of}: approve ${what[s.what] ?? 'the transaction'} in your wallet`;
  });

  /**
   * Counts the file choices. Reading and compressing take time, so a run
   * compares its own number after every wait and stops once a later choice,
   * a removal or a switch of the form has taken over.
   */
  private fileChoice = 0;
  /** A chosen file is being read or compressed, for the note in the dropzone. */
  readingFile = false;

  private endFileRead(): void {
    this.fileChoice++;
    this.readingFile = false;
  }

  /** Ends any file still being read and leaves nothing to inscribe. */
  private dropFile(): void {
    this.endFileRead();
    this.pickedFile = null;
    this.compression = null;
    this.compressEnabled = false;
  }

  private async handleFile(file: File): Promise<void> {
    this.dropFile();
    const choice = this.fileChoice;
    this.readingFile = true;
    this.orchestrator.setContent(null);
    this.fileError = '';
    this.mintGateError = '';
    this.cd.markForCheck();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (choice !== this.fileChoice) { return; }
      const contentType = detectMimeType(bytes) ?? (file.type || 'application/octet-stream');

      if (BLOCKED_CONTENT_TYPES.includes(contentType.toLowerCase().split(';')[0].trim())) {
        this.fileError = `JavaScript files (${contentType}) can't be inscribed here.`;
        return;
      }

      if (bytes.length > MAX_CONTENT_BYTES) {
        this.fileError = `This file is ${Math.ceil(bytes.length / 1000)} KB. On-chain inscriptions are capped at ${MAX_CONTENT_BYTES / 1000} KB. Compress it or pick a smaller file.`;
        return;
      }

      // Pre-check compression; default the toggle on only when it's worth it.
      // Pass the same-origin wasm URL so Chrome/Edge (no native brotli encoder)
      // can still try brotli; Safari/Firefox/Node use their native one and
      // never fetch it. Built from document.baseURI to survive a <base href>.
      let compression: CompressionAssessment | null;
      try {
        compression = await assessCompression(bytes, contentType, {
          brotliWasmUrl: new URL('assets/brotli_wasm_bg.wasm', document.baseURI).href,
        });
      } catch {
        compression = null;
      }
      if (choice !== this.fileChoice) { return; }
      // File, compression and content change in one step, so what the form
      // names is always what would be inscribed.
      this.pickedFile = { name: file.name, bytes, contentType, sizeBytes: bytes.length };
      this.compression = compression;
      this.compressEnabled = compression?.worthIt ?? false;
      this.syncContent();
    } catch {
      if (choice !== this.fileChoice) { return; }
      this.dropFile();
      this.orchestrator.setContent(null);
      this.fileError = 'Could not read that file. Please try another.';
    } finally {
      if (choice === this.fileChoice) { this.readingFile = false; }
      this.cd.markForCheck();
    }
  }

  /** `true` when a content_encoding tag applies to the current body. */
  get isCompressed(): boolean {
    return this.compressEnabled && !!this.compression?.worthIt;
  }

  /** The winning codec's content_encoding value, or undefined when off/none. */
  get activeContentEncoding(): InscriptionContentEncoding | undefined {
    const c = this.compression;
    return this.isCompressed && c && c.bestEncoding !== 'none' ? c.bestEncoding : undefined;
  }

  /**
   * The bytes actually inscribed: the compressed output when compression is on
   * and worth it, otherwise the raw file. One source of truth for setContent
   * and the pre-flight gate so the two never disagree.
   */
  private finalBody(): Uint8Array | null {
    const file = this.pickedFile;
    if (!file) {return null;}
    const c = this.compression;
    return this.isCompressed && c ? c.compressed : file.bytes;
  }

  /** User flipped the compression checkbox: re-sync content + cost. */
  toggleCompression(enabled: boolean): void {
    this.compressEnabled = enabled;
    this.syncContent();
    this.cd.markForCheck();
  }

  // ---- Metadata -----------------------------------------------------------

  /** `true` when the JSON textarea holds something that won't encode. */
  get metadataInvalid(): boolean {
    return !!this.metadataError;
  }

  addMetadataRow(): void {
    this.metadataRows.push({ key: '', value: '' });
    this.cd.markForCheck();
  }

  removeMetadataRow(i: number): void {
    this.metadataRows.splice(i, 1);
    this.rebuildMetadata();
  }

  setMetadataRow(i: number, key: string, value: string): void {
    const row = this.metadataRows[i];
    if (!row) {return;}
    row.key = key;
    row.value = value;
    this.rebuildMetadata();
  }

  onMetadataJsonChange(json: string): void {
    this.metadataJson = json;
    this.rebuildMetadata();
  }

  /** Switch author mode, carrying the current object across when it can. */
  switchMetadataMode(mode: 'kv' | 'json'): void {
    this.metadataModeHint = '';
    if (mode === this.metadataMode) {return;}

    if (mode === 'json') {
      const obj = this.kvToObject();
      this.metadataJson = Object.keys(obj).length ? JSON.stringify(obj, null, 2) : '';
      this.metadataMode = 'json';
    } else {
      const parsed = this.parseJsonMetadata();
      if (parsed.ok && this.isFlatPrimitiveObject(parsed.value)) {
        this.metadataRows = Object.entries(parsed.value).map(([key, v]) => ({
          key,
          value: v === null ? '' : String(v),
        }));
        this.metadataMode = 'kv';
      } else {
        // Nested / array / invalid JSON: JSON mode stays authoritative so we
        // never silently drop structure the flat editor can't hold.
        this.metadataModeHint = parsed.ok
          ? 'This JSON is nested or an array. The key-value editor only handles a flat object, so it stays in JSON mode.'
          : 'Fix the JSON before switching to the key-value editor.';
        this.cd.markForCheck();
        return;
      }
    }
    this.rebuildMetadata();
  }

  private kvToObject(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const { key, value } of this.metadataRows) {
      const k = key.trim();
      if (k) {obj[k] = value;}
    }
    return obj;
  }

  private parseJsonMetadata(): { ok: true; value: unknown } | { ok: false } {
    const raw = this.metadataJson.trim();
    if (!raw) {return { ok: true, value: {} };}
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false };
    }
  }

  private isFlatPrimitiveObject(v: unknown): v is Record<string, string | number | boolean | null> {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {return false;}
    return Object.values(v as Record<string, unknown>).every(
      (x) => x === null || ['string', 'number', 'boolean'].includes(typeof x));
  }

  /** Re-encode the current metadata to CBOR and push it into the content. */
  private rebuildMetadata(): void {
    this.metadataError = '';
    this.metadataModeHint = '';

    let obj: unknown;
    if (this.metadataMode === 'kv') {
      obj = this.kvToObject();
    } else {
      const parsed = this.parseJsonMetadata();
      if (!parsed.ok) {
        this.metadataError = 'Invalid JSON. Fix it or clear the field to inscribe without metadata.';
        this.metadataBytes = null;
        this.syncContent();
        this.cd.markForCheck();
        return;
      }
      obj = parsed.value;
    }

    const isEmpty =
      obj == null ||
      (Array.isArray(obj) && obj.length === 0) ||
      (typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj as object).length === 0);

    if (isEmpty) {
      this.metadataBytes = null;
    } else {
      try {
        this.metadataBytes = encodeCborDeterministic(obj);
      } catch {
        this.metadataError = 'This metadata could not be encoded. Please simplify it.';
        this.metadataBytes = null;
      }
    }
    // The 350 KB cap bounds body + metadata + note (not just the file):
    // large metadata must not push the reveal past standard relay. Setting
    // metadataError here blocks the mint (metadataInvalid) with feedback.
    if (this.metadataBytes && !this.metadataError) {
      const body = this.finalBody() ?? new Uint8Array(0);
      if (this.totalContentBytes(body) > MAX_CONTENT_BYTES) {
        this.metadataError = `This metadata pushes the inscription over the ${MAX_CONTENT_BYTES / 1000} KB on-chain limit. Trim it or pick a smaller file.`;
      }
    }
    this.syncContent();
    this.cd.markForCheck();
  }

  private resetMetadata(): void {
    this.metadataMode = 'kv';
    this.metadataRows = [];
    this.metadataJson = '';
    this.metadataError = '';
    this.metadataModeHint = '';
    this.metadataBytes = null;
  }

  // ---- Delegate mode ------------------------------------------------------

  /** ord inscription id shape: 64 hex, then 'i', then a non-negative index. */
  private isValidInscriptionId(id: string): boolean {
    return /^[0-9a-f]{64}i\d+$/i.test(id);
  }

  /** The validated target id (for preview + wiring), or null while empty/invalid. */
  get delegatePreviewId(): string | null {
    const id = this.delegateId.trim();
    return id && !this.delegateIdError ? id : null;
  }

  /** `true` while delegate mode has no usable target id (blocks mint). */
  get delegateInvalid(): boolean {
    return this.inscribeMode === 'delegate' && !this.delegatePreviewId;
  }

  /** Is there something to inscribe? A picked file, a valid delegate id, or batch files. */
  get hasContent(): boolean {
    if (this.batchMode) { return this.batchFiles.length > 0; }
    return this.inscribeMode === 'delegate' ? !!this.delegatePreviewId : !!this.pickedFile;
  }

  /**
   * Whether the inscribe button is disabled. Centralised here (not spelled out
   * in the template) so every validity check is in one place and a new one
   * can't be added to a getter but forgotten in the button's `[disabled]`.
   */
  get mintDisabled(): boolean {
    return this.form.invalid
      || this.repricing()
      || !this.takesClick()
      || !this.repeatConfirmed()
      || !this.hasFundingSource()
      || !this.snap().assetConsentGiven
      || !this.hasContent
      || this.metadataInvalid
      || this.delegateInvalid
      || this.galleryInvalid
      || this.rareSatBlocked
      || this.batchInvalid
      || this.batchParentsInvalid
      || !!this.traitDuplicateName;
  }

  /** The line at the price: the page adds no fee of its own (the maintainer's wording). */
  readonly noServiceFee = 'No service fee. You pay only the Bitcoin network fee.';

  /**
   * The formats named under the dropzone: common ones as examples, since every
   * type except JavaScript (BLOCKED_CONTENT_TYPES) can be inscribed.
   */
  readonly acceptedFormats = 'PNG, JPEG, GIF, WEBP, SVG, HTML, TXT, JSON, PDF, MP4 and more (no JavaScript)';

  /** The three things the form can inscribe, in the order the switch shows them. */
  readonly modes: ReadonlyArray<{ mode: InscribeFormMode; label: string; icon: IconName }> = [
    { mode: 'file', label: 'File', icon: 'file-alt' },
    { mode: 'batch', label: 'Batch', icon: 'layer-group' },
    { mode: 'delegate', label: 'Delegate', icon: 'link' },
  ];

  /** The switch position: batch, or else the single flow's file or delegate input. */
  get mode(): InscribeFormMode {
    return this.batchMode ? 'batch' : this.inscribeMode;
  }

  selectMode(mode: InscribeFormMode): void {
    this.toggleBatchMode(mode === 'batch');
    if (mode !== 'batch') {
      this.switchInscribeMode(mode);
    }
  }

  /** Switch between the file dropzone and the delegate-id input. */
  switchInscribeMode(mode: 'file' | 'delegate'): void {
    if (mode === this.inscribeMode) {return;}
    this.inscribeMode = mode;
    this.fileError = '';
    this.mintGateError = '';
    // The dropzone + compression don't apply to an empty-body delegate, and
    // the way back to the file starts with an empty dropzone.
    this.dropFile();
    if (mode === 'file') {
      this.delegateId = '';
      this.delegateIdError = '';
    }
    this.syncContent();
    this.cd.markForCheck();
  }

  onDelegateIdChange(id: string): void {
    this.delegateId = id;
    const trimmed = id.trim();
    this.delegateIdError = !trimmed || this.isValidInscriptionId(trimmed)
      ? ''
      : 'Enter a valid inscription id: 64 hex characters, then "i", then an index (e.g. abcd…i0).';
    this.syncContent();
    this.cd.markForCheck();
  }

  /** Push the current content into the orchestrator (no tip: no service fee). */
  private syncContent(): void {
    if (this.batchMode) { this.syncBatch(); return; }
    const note = this.noteControl.value.trim();
    const title = this.titleControl.value.trim();
    const traits = this.buildTraits();
    const gallery = this.buildGallery();
    const metaprotocol = this.metaprotocolControl.value.trim();
    const postage = this.postageControl.value;
    const commitFee = this.commitFeeRateControl.value;
    const common = {
      note: note || undefined,
      metadata: this.metadataBytes ?? undefined,
      ...(title ? { title } : {}),
      ...(traits.length ? { traits } : {}),
      ...(gallery.length ? { gallery } : {}),
      ...(metaprotocol ? { metaprotocol } : {}),
      // Omit at the default (546): the SDK already defaults postageSats to it.
      ...(postage && postage !== INSCRIBE_POSTAGE_SATS ? { postageSats: postage } : {}),
      // Omit when empty: the commit then pays the reveal's fee rate.
      ...(commitFee && commitFee > 0 ? { commitFeeRatePerVbyte: commitFee } : {}),
      // The picked rare sat, when one is selected and buildable (see updateSatTarget).
      ...(this.satTarget ? { satTarget: this.satTarget } : {}),
    };

    if (this.inscribeMode === 'delegate') {
      const id = this.delegatePreviewId;
      if (!id) {this.orchestrator.setContent(null); return;}
      // A delegate carries no body of its own; ord serves the target's content.
      this.orchestrator.setContent({ source: { kind: 'delegate', delegate: id }, ...common });
      return;
    }

    const body = this.finalBody();
    if (!this.pickedFile || !body) {this.orchestrator.setContent(null); return;}
    this.orchestrator.setContent({
      source: { kind: 'file', body, contentType: this.pickedFile.contentType },
      contentEncoding: this.activeContentEncoding,
      ...common,
    });
  }

  // ---- Traits editor -------------------------------------------------------
  addTraitRow(): void {
    this.traitRows = [...this.traitRows, { name: '', value: '' }];
    this.cd.markForCheck();
  }

  removeTraitRow(index: number): void {
    this.traitRows = this.traitRows.filter((_, i) => i !== index);
    this.onTraitsChanged();
  }

  onTraitNameChange(index: number, name: string): void {
    this.traitRows = this.traitRows.map((r, i) => i === index ? { ...r, name } : r);
    this.onTraitsChanged();
  }

  onTraitValueChange(index: number, value: string): void {
    this.traitRows = this.traitRows.map((r, i) => i === index ? { ...r, value } : r);
    this.onTraitsChanged();
  }

  private onTraitsChanged(): void {
    this.syncContent();
    this.cd.markForCheck();
  }

  /**
   * Ordered [name, value] pairs from the editor, dropping empty-named rows.
   * Values stay strings (the common trait shape); the row order is preserved,
   * so it is the on-chain order.
   */
  private buildTraits(): Array<[string, string]> {
    return this.traitRows
      .map((r) => [r.name.trim(), r.value] as [string, string])
      .filter(([name]) => name.length > 0);
  }

  /**
   * The first trait name that appears more than once (case-sensitive, matching
   * ord), or '' if none. ord drops the whole properties field on a duplicate,
   * so the editor warns before the mint's `duplicate-trait` error.
   */
  get traitDuplicateName(): string {
    const seen = new Set<string>();
    for (const [name] of this.buildTraits()) {
      if (seen.has(name)) { return name; }
      seen.add(name);
    }
    return '';
  }

  // ---- Gallery editor ------------------------------------------------------
  addGalleryRow(): void {
    this.galleryRows = [...this.galleryRows, { id: '' }];
    this.cd.markForCheck();
  }

  removeGalleryRow(index: number): void {
    this.galleryRows = this.galleryRows.filter((_, i) => i !== index);
    this.onGalleryChanged();
  }

  onGalleryIdChange(index: number, id: string): void {
    this.galleryRows = this.galleryRows.map((r, i) => i === index ? { id } : r);
    this.onGalleryChanged();
  }

  private onGalleryChanged(): void {
    this.syncContent();
    this.galleryCheck$.next();
    this.cd.markForCheck();
  }

  /**
   * Ordered inscription ids from the editor, dropping empty rows. Row order is
   * preserved, so it is the on-chain gallery order. Malformed ids are passed
   * through: the mint gate (and the per-row status) is the backstop.
   */
  private buildGallery(): string[] {
    return this.galleryRows
      .map((r) => r.id.trim())
      .filter((id) => id.length > 0);
  }

  /**
   * Look up every well-formed gallery id we have not resolved yet against our
   * ord instance, caching the result. 'unknown' (a failed lookup) is not
   * cached as definitive, so it is retried on the next change. A whole-batch
   * failure is swallowed: the rows just stay in the 'checking' state.
   */
  private async checkGalleryExistence(): Promise<void> {
    const ids = this.buildGallery().filter((id) => this.isValidInscriptionId(id));
    const toCheck = ids.filter((id) => {
      const s = this.galleryExistence.get(id);
      return s === undefined || s === 'unknown';
    });
    if (!toCheck.length) { return; }
    try {
      const result = await checkInscriptionsExist(toCheck, { ordBaseUrl: environment.ordBaseUrls[0] });
      for (const [id, state] of result) { this.galleryExistence.set(id, state); }
    } catch {
      // Leave the rows in 'checking'; a failed lookup is never shown as missing.
    }
    this.cd.markForCheck();
  }

  /**
   * The display status of one gallery row, for the template. 'unknown' from
   * the server (a failed lookup) maps to 'checking', never 'missing'.
   */
  galleryItemStatus(id: string): 'empty' | 'invalid' | 'checking' | 'exists' | 'missing' {
    const trimmed = id.trim();
    if (!trimmed) { return 'empty'; }
    if (!this.isValidInscriptionId(trimmed)) { return 'invalid'; }
    const state = this.galleryExistence.get(trimmed);
    if (state === undefined || state === 'unknown') { return 'checking'; }
    if (state === 'exists') { return 'exists'; }
    return 'missing';
  }

  /** `true` while any gallery row is malformed or points at a missing inscription (blocks mint). */
  get galleryInvalid(): boolean {
    return this.galleryRows.some((r) => {
      const status = this.galleryItemStatus(r.id);
      return status === 'invalid' || status === 'missing';
    });
  }

  // ---- Rare-sat picker -----------------------------------------------------
  /**
   * Scan the ordinals address's coins for notable sats. One ord `/output`
   * lookup per coin (via `findRareSatsInOutputs`, needs a sat index), so it is
   * lazy: the user asks for it. A whole-scan failure sets `rareSatError`; a
   * per-coin lookup failure comes back as a `status: 'unknown'` row, never as
   * "this coin holds nothing".
   */
  async scanForRareSats(ordinalsAddress: string): Promise<void> {
    const scan = ++this.rareSatScan;
    this.rareSatLoading = true;
    this.rareSatError = '';
    this.cd.markForCheck();
    try {
      // Cat21Service.getUtxos dedupes electrs's transient double-listing at
      // the source, so both this scan and the funding pick get a clean list.
      const utxos = await firstValueFrom(this.cat21.getUtxos(ordinalsAddress));
      // `scan` reads the whole coin, so each row names what else it carries
      // and carries the SDK's refusal when that rules the sat out.
      const rows = await findRareSatsInOutputs(utxos, { ordBaseUrl: environment.ordBaseUrls[0], scan: this.fundingScan });
      if (scan !== this.rareSatScan) { return; }
      this.rareSatRows = rows;
    } catch {
      if (scan !== this.rareSatScan) { return; }
      this.rareSatError = 'Could not scan for rare sats. Please try again.';
      this.rareSatRows = null;
    } finally {
      if (scan === this.rareSatScan) {
        this.rareSatLoading = false;
        this.cd.markForCheck();
      }
    }
  }

  /** Counts the rare-sat scans: an answer for an earlier account or scan is dropped. */
  private rareSatScan = 0;

  /** Forgets the scan, the picked sat and the target built from it, and ends a running scan. */
  private dropRareSats(): void {
    this.rareSatScan++;
    this.rareSatLoading = false;
    this.rareSatRows = null;
    this.rareSatError = '';
    this.selectedRareSat = null;
    this.updateSatTarget();
  }

  /** Coins the scan found a rare sat on (the only ones the picker offers). */
  get rareSatCandidates(): SatPickerRow<TxnOutput>[] {
    return (this.rareSatRows ?? []).filter((r) => r.status === 'scanned' && r.rareSat !== null);
  }

  /** Coins whose lookup failed (shown as "couldn't check", NOT "no rare sat"). */
  get rareSatUnknownCount(): number {
    return (this.rareSatRows ?? []).filter((r) => r.status === 'unknown').length;
  }

  /** A scan ran and returned rows, but none carry a rare sat (all common / unknown). */
  get rareSatScannedEmpty(): boolean {
    return this.rareSatRows !== null && this.rareSatCandidates.length === 0;
  }

  /** Toggle a rare-sat row as the inscribe target (re-click clears it). */
  pickRareSat(row: SatPickerRow<TxnOutput>): void {
    this.selectedRareSat = this.selectedRareSat === row ? null : row;
    this.updateSatTarget();
    this.syncContent();
    this.cd.markForCheck();
  }

  /** Clear the rare-sat target (inscribe onto a fresh common sat again). */
  clearRareSat(): void {
    this.selectedRareSat = null;
    this.updateSatTarget();
    this.syncContent();
    this.cd.markForCheck();
  }

  /**
   * Derive the satTarget for the picked rare sat, once per pick (not per
   * keystroke). Built via the SDK's inscribeSatSourceFromRow, which derives
   * scriptPubKey (tweaked output key) + tapInternalKey (untweaked internal
   * key) from the wallet's ordinals key and THROWS on a key that does not
   * derive the coin's address, before any signature. A sat that sits below its
   * coin's dust floor needs a padding coin: the orchestrator sources one during
   * recompute (surfaced as `snapshot.padding`), so nothing is blocked here for
   * padding, only a key that cannot be derived leaves the target unbuilt.
   */
  private updateSatTarget(): void {
    this.rareSatTargetError = '';
    this.satTarget = undefined;
    const row = this.selectedRareSat;
    if (!row || !row.rareSat || !this.currentWallet) { return; }
    try {
      const source = inscribeSatSourceFromRow(row, {
        ordinalsPublicKey: this.currentWallet.ordinalsPublicKey,
        network: this.network,
      });
      if (source) { this.satTarget = { kind: 'in-utxo', utxo: source, offset: source.offset }; }
    } catch (err) {
      this.rareSatTargetError = inscribeUserMessage(err);
    }
  }

  /**
   * A rare sat is picked but no satTarget could be produced: the key derivation
   * failed (the connected wallet's ordinals key does not derive the coin's
   * address). Blocks the mint so the inscription never silently lands on a
   * common sat instead of the one the user chose.
   */
  get rareSatBlocked(): boolean {
    return !!this.selectedRareSat?.rareSat && !this.satTarget;
  }

  /** Why the picked rare sat is blocked, for the template (the key-mismatch text). */
  get rareSatBlockReason(): string {
    if (!this.rareSatBlocked) { return ''; }
    return this.rareSatTargetError || 'This sat cannot be targeted from the connected wallet.';
  }

  /** The padding coin the orchestrator sourced for the picked sat's alignment output, or null. */
  readonly rareSatPadding = computed(() => this.snap().padding);

  /**
   * Total on-chain content bytes: body + CBOR metadata + note. The 350 KB
   * cap must bound this SUM, not just the file body, otherwise large
   * metadata (uncapped by the file dropzone) can push the reveal over
   * standard relay. Inscriptions are immutable, so this is a hard gate.
   */
  private totalContentBytes(body: Uint8Array): number {
    const note = this.noteControl.value.trim();
    return body.length + (this.metadataBytes?.length ?? 0) + new TextEncoder().encode(note).length;
  }

  // ---- Cost readouts ------------------------------------------------------

  /**
   * Exact wallet debit, dust-aware, for the coin the inscription WILL spend:
   * the SDK's `resolvedFundingUtxo`, which honours a pick the SDK still
   * accepts and is otherwise the recommendation it may spend on its own. Null
   * while nothing funds it: a blocked coin is not what anyone pays.
   */
  totalSpendSats(wallet: WalletInfo | null | undefined): number | null {
    const coin = this.snap().resolvedFundingUtxo;
    if (!coin) {return null;}
    const key = outpointKey(coin);
    const simulation = this.snap().simulations.find((s) => outpointKey(s.utxo) === key)?.simulation;
    if (!simulation) {return null;}
    const funding = simulation.fundingRequirementSats;
    if (!wallet) {return funding;}
    const changeMin = getMinimumUtxoSize(wallet.paymentAddress);
    const change = coin.value - funding;
    return change < changeMin ? coin.value : funding;
  }

  /**
   * The price before a wallet connects: the snapshot's `preConnectEstimate`,
   * the held content simulated by the SDK at the fee rate. Null once a wallet
   * is set, and for content the SDK cannot build (its message says why).
   */
  readonly preConnectEstimate = computed(() => this.snap().preConnectEstimate);

  /** The SDK's preview of the coin the inscription WILL spend, or null while nothing funds it. */
  activePreview(): InscribePreview | null {
    const coin = this.snap().resolvedFundingUtxo;
    if (!coin) { return null; }
    const key = outpointKey(coin);
    return this.snap().simulations.find((s) => outpointKey(s.utxo) === key)?.preview ?? null;
  }

  /**
   * What the coin being spent pays beyond the chosen rate on its commit: the
   * snapshot's `resolvedAbsorbedSubDustSats`, change too small to come back,
   * already inside the commit fee. 0 when it pays the rate or nothing resolves.
   */
  activeLeftoverSats(): number {
    return this.snap().resolvedAbsorbedSubDustSats ?? 0;
  }

  /** The cost line and Details: the funding coin's preview. Every number is the SDK's. */
  costView(): InscribeCostView | null {
    const p = this.activePreview();
    return p ? {
      totalSats: p.totalSpentSats,
      vsize: p.commitVsize + p.revealVsize,
      commitVsize: p.commitVsize,
      commitFeeSats: p.commitFeeSats,
      revealVsize: p.revealVsize,
      revealFeeSats: p.revealFeeSats,
      postageSats: p.postageSats,
      changeSats: p.changeSats,
      breakdown: p.revealBreakdown,
    } : null;
  }

  /** The reveal's weight against the relay limit, for the bar in Details: the snapshot's verdict. */
  weightVerdict(): RevealWeightVerdict | null {
    return this.snap().revealWeight;
  }

  /** The bar's fill, in percent of the limit, capped at 100. */
  weightPercent(verdict: RevealWeightVerdict): number {
    return Math.min(100, (verdict.revealWeight / verdict.limit) * 100);
  }

  /**
   * The reveal's cost by part, as Details lists it. A single inscription lists
   * its parts that take any weight; a batch lists each file's total. The rest
   * (envelope frame, key, signature, inputs, outputs) closes the list. The rows
   * add up to the reveal fee exactly (the SDK's breakdown does).
   */
  costRows(view: InscribeCostView): InscribeCostRow[] {
    const total = (p: RevealCostPart[]): RevealCostPart => p.reduce(
      (a, b) => ({ envelopeBytes: a.envelopeBytes + b.envelopeBytes, weight: a.weight + b.weight, vbytes: a.vbytes + b.vbytes, feeSats: a.feeSats + b.feeSats }),
      { envelopeBytes: 0, weight: 0, vbytes: 0, feeSats: 0 },
    );
    const parts = view.breakdown.inscriptions;
    const rows: InscribeCostRow[] = [];
    if (parts.length === 1) {
      for (const name of Object.keys(REVEAL_PART_LABELS) as RevealPartName[]) {
        const part = parts[0][name];
        if (part.weight > 0) { rows.push({ label: REVEAL_PART_LABELS[name], feeSats: part.feeSats, vbytes: part.vbytes }); }
      }
    } else {
      parts.forEach((inscription, i) => {
        const sum = total(Object.values(inscription));
        rows.push({ label: this.batchFiles[i]?.name ?? `Inscription ${i + 1}`, feeSats: sum.feeSats, vbytes: sum.vbytes });
      });
    }
    rows.push({ label: 'Transaction frame', feeSats: view.breakdown.rest.feeSats, vbytes: view.breakdown.rest.vbytes });
    return rows;
  }

  /** The SDK's sentence when the reveal is too heavy to relay, shown before the click. */
  readonly weightMessage = computed(() => (this.snap().revealWeight?.tooHeavy ? this.userMessage() : null));

  /**
   * The custody caveat split for the form: its first sentence is the one muted
   * line, the rest opens behind "Why?". The SDK text is shown unchanged.
   */
  custodyCaveatParts(wallet: WalletInfo | null | undefined): { first: string; rest: string } {
    return splitCaveat(this.custodyCaveat(wallet));
  }

  // ---- Commands -----------------------------------------------------------

  /**
   * The fee field's first value, the first recommendation (the High segment's
   * rate as the fee bar shows it, so field and bar name the same number). It
   * never lands under the cursor: see {@link FeeSeed}.
   */
  readonly feeSeed = new FeeSeed((rate) => {
    this.cfeeRate.setValue(rate);
    this.feeRateDisplay = String(rate);
    this.orchestrator.setFeeRate(rate);
    this.cd.detectChanges();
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

  /** The message under the postage field while its text is no whole number, the SDK's words for every family page. */
  readonly satAmountInputError = SAT_AMOUNT_INPUT_ERROR;

  /** The postage as typed, read by the SDK's `parseSatAmountInput`: digits with spaces, never a comma, a point or an exponent. */
  onPostageInput(raw: string): void {
    this.postageDisplay = raw;
    const read = parseSatAmountInput(raw);
    this.postageControl.setValue(read.kind === 'amount' ? read.sats : null);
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

  /** A row that can't fund the inscription at the current rate is unpickable:
   *  the rule lives HERE, in the handler, not only in the template's hidden
   *  button, so a coin the user can't spend can never become the selection
   *  (FAMILY_UX). */
  selectPaymentOutput(row: ViableInscribeSimulation): void {
    if (!row.available) { return; }
    this.orchestrator.setSelectedUtxo(row.paymentOutput);
    // Choosing a coin closes the list, as a second click on "Change" does.
    this.coinList.open.set(false);
  }

  /** Template handler: per-row "Scan" / "Retry scan" button. The row's own
   *  scan runs first, because `rescanFunding()` scans only the coins that cover
   *  the inscription, and a row that does not cover would keep its old badge.
   *  A retried row then re-decides the funding once its scan answers: the
   *  verdict was taken while that coin's content was unknown, and
   *  `rescanFunding()` brings the recommendation and a pin's
   *  `contents-changed` up to the new scan. */
  scanRow(row: ViableInscribeSimulation): void {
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

  /** A whole, non-negative number of sats: what the formatters take. */
  readonly isSatAmount = isSatAmount;

  /** A sat amount as every family surface writes it ("21 000 sats"), from the SDK. */
  readonly sat = formatSatAmount;

  /** `<txid>:<vout>` with only its txid shortened, from the SDK. */
  readonly shortOutpoint = shortenOutpoint;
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
  landingMark(row: ViableInscribeSimulation): LandingRefusal | null {
    return landingMarkOf(row, this.snap());
  }

  /** Every string of `row`'s card, from the SDK's `coinCardView`. */
  coinCard(row: ViableInscribeSimulation, fiat: FiatRate | null): CoinCardView {
    return coinCardOf(row, this.snap(), this.snap().candidateFees.find((f) => outpointKey(f) === outpointKey(row.paymentOutput)) ?? null, (name) => this.runeTxEtching(name), fiat);
  }



  runeTxEtching(name: string): string | null {
    return this.runeResolver.resolved().get(name) ?? null;
  }

  /**
   * Whether the connected wallet hands out one address for both payments and
   * ordinals. Delegates to the SDK's {@link usesSingleAddress} (single source
   * of truth): it compares the two addresses actually returned, covering every
   * single-address wallet (UniSat, Wizz, OKX, Binance, Alby) without a
   * per-wallet list.
   */
  isSingleAddressWallet(wallet: WalletInfo | null | undefined): boolean {
    return usesSingleAddress(wallet);
  }

  /**
   * The approved single-address custody caveat, printed verbatim (never
   * rewritten). Called with the 'cats' noun because every inscribe through the
   * SDK also mints CAT-21 cats on the single address (nLockTime=21), and with
   * the connected wallet's display label so the sentence names it ("Your
   * UniSat wallet keeps..."). The SDK owns the wording and the opener grammar,
   * so a refinement is a pin bump, not a copy edit here.
   */
  custodyCaveat(wallet: WalletInfo | null | undefined): string {
    return singleAddressCaveat('cats', wallet ? KnownOrdinalWallets[wallet.type]?.label : undefined);
  }

  inscriptionId(revealTxId: string): string {
    return `${revealTxId}i0`;
  }

  inscribe(wallet: WalletInfo): void {
    // The preview and its coin belong to the last finished recompute; a click
    // inside the window would sign the new rate against the old pick.
    if (this.repricing()) { return; }
    if (this.batchMode) { this.inscribeBatch(wallet); return; }
    // The gate + orchestrator see the exact bytes that land on-chain
    // (compressed when the box is ticked, or empty for a delegate), so the
    // size check is accurate.
    let body: Uint8Array;
    let contentType: string | undefined;
    if (this.inscribeMode === 'delegate') {
      if (!this.delegatePreviewId) {return;}
      body = new Uint8Array(0);
    } else {
      const b = this.finalBody();
      if (!this.pickedFile || !b) {return;}
      body = b;
      contentType = this.pickedFile.contentType;
    }
    this.mintGateError = '';
    this.mintAttempted = true;
    // A new click confirms the coin the panel shows now.
    this.fundingReconfirm.set(null);

    // The 350 KB cap must bound the TOTAL content (body + metadata + note),
    // not just the file body the SDK gate sees. Inscriptions are immutable,
    // so this is a hard stop.
    const total = this.totalContentBytes(body);
    if (total > MAX_CONTENT_BYTES) {
      this.mintGateError = `This inscription is ${Math.ceil(total / 1000)} KB (file + metadata + note); the on-chain cap is ${MAX_CONTENT_BYTES / 1000} KB. Trim the metadata or pick a smaller file.`;
      this.cd.detectChanges();
      return;
    }

    const gate = validateInscribeOperation({
      config: {
        network: this.network,
        maxFeeRatePerVbyte: FEE_RATE_INPUT_MAX_SAT_PER_VBYTE,
        maxContentBytes: MAX_CONTENT_BYTES,
        blockedContentTypes: BLOCKED_CONTENT_TYPES,
        // Skip the self-send guard for single-address wallets
        // (Unisat/Wizz/OKX): payment === ordinals is by design there.
        ownPaymentAddress: wallet.paymentAddress === wallet.ordinalsAddress
          ? undefined
          : wallet.paymentAddress,
      },
      operation: {
        kind: 'inscribe',
        intent: {
          recipient: wallet.ordinalsAddress,
          feeRate: this.cfeeRate.value,
          body,
          contentType,
        },
      },
    });

    if (gate.ok) {
      // No re-sync here: every input syncs the content when it changes, and a
      // re-sync would mark the preview stale and the SDK would refuse the click.
      // Watch-only (xpub) wallets sign via the export/paste bridge; injected
      // wallets ignore the callback, so it is passed unconditionally.
      const prompt = (unsigned: { base64: string; hex: string }) =>
        firstValueFrom(this.psbtExportPrompt.promptForSignedPsbt(unsigned, this.snap().signing?.what === 'commit' ? 'inscription' : 'inscription-reveal'));
      this.history.nameNext(this.inscribeMode === 'delegate' || !this.pickedFile ? null : [this.pickedFile.name]);
      this.listWhenOver(this.orchestrator.mint(prompt, { repeats: this.repeatConfirmed() ? this.openInscribes() : [] }));
      return;
    }

    // ordpool's tsconfig is non-strict (mempool fork), so TS doesn't
    // narrow the discriminated union after `if (gate.ok)`. Cast to the
    // failure arm explicitly.
    const failure = gate as Extract<InscribeOperationGateResult, { ok: false }>;
    const detail = failure.detail ? ': ' + failure.detail : '';
    this.mintGateError = `Inscription refused (${failure.reason}${detail}). This is a safety check. Please report if you were inscribing a normal file.`;
    this.cd.detectChanges();
  }

  /**
   * Mint a batch: gate every entry with the same safety check as a single
   * inscribe (JS-MIME block, size cap, self-send guard), then build + broadcast
   * the whole batch through the orchestrator. With no parents the wallet signs
   * once, exactly like a single inscribe.
   */
  private inscribeBatch(wallet: WalletInfo): void {
    this.mintGateError = '';
    this.mintAttempted = true;
    this.fundingReconfirm.set(null);
    if (!this.batchFiles.length) { return; }
    // The SDK's batch gate: every body, the sum of all bodies against the batch
    // cap (DEFAULT_MAX_BATCH_CONTENT_BYTES), and each entry's recipient.
    const batchGate = validateInscribeOperation({
      config: {
        network: this.network,
        maxFeeRatePerVbyte: FEE_RATE_INPUT_MAX_SAT_PER_VBYTE,
        maxContentBytes: MAX_CONTENT_BYTES,
        blockedContentTypes: BLOCKED_CONTENT_TYPES,
        ownPaymentAddress: wallet.paymentAddress === wallet.ordinalsAddress ? undefined : wallet.paymentAddress,
      },
      operation: {
        kind: 'inscribe_batch',
        intent: {
          recipient: wallet.ordinalsAddress,
          feeRate: this.cfeeRate.value,
          // Each entry's own destination, or the shared recipient: the gate checks
          // address, network and self-send per entry.
          inscriptions: this.batchFiles.map((f) => ({ body: f.bytes, contentType: f.contentType, recipient: f.destination.trim() || undefined })),
        },
      },
    });
    if (!batchGate.ok) {
      const failure = batchGate as Extract<InscribeOperationGateResult, { ok: false }>;
      this.mintGateError = failure.reason === 'batch-content-too-large'
        ? `This batch is ${Math.ceil(this.batchTotalBytes / 1000)} KB; all files together may be at most ${DEFAULT_MAX_BATCH_CONTENT_BYTES / 1000} KB. Remove a file.`
        : `Batch refused (${failure.reason}${failure.detail ? ': ' + failure.detail : ''}). This is a safety check.`;
      this.cd.detectChanges();
      return;
    }
    const prompt = (unsigned: { base64: string; hex: string }) =>
      firstValueFrom(this.psbtExportPrompt.promptForSignedPsbt(unsigned, this.snap().signing?.what === 'commit' ? 'inscription' : 'inscription-reveal'));
    this.history.nameNext(this.batchFiles.map((f) => f.name));
    this.listWhenOver(this.orchestrator.mint(prompt, { repeats: this.repeatConfirmed() ? this.openInscribes() : [] }));
  }

  /** Whatever the attempt left in the history is in the list below the form once it is over. */
  private listWhenOver(attempt: Promise<{ commitTxId: string }>): void {
    attempt.finally(() => this.history.nameNext(null)).then(
      ({ commitTxId }) => { this.cd.markForCheck(); return this.history.attemptSucceeded(commitTxId); },
      (err: unknown) => { this.onMintFailed(err); return this.history.attemptFailed(); },
    ).catch((err: unknown) => console.error('[inscribe] the past inscriptions cannot be read:', err));
  }

  /**
   * A refused or failed inscribe. The snapshot already carries the person-facing
   * message; three failures also need something the snapshot cannot hold.
   *
   * - `InscribeRevealPendingError`: the commit may be out while its reveal is
   *   not. The signed reveal is kept for {@link resendReveal}.
   * - `commit-outcome-unknown` with a pair the browser did not keep: the person
   *   may have sent the commit, and only this page has the reveal, to be copied.
   * - `FundingSelectionChangedError`: the picked coin is gone or no longer
   *   covers, and nothing was signed. The stale pin is released, because the
   *   SDK re-checks it on every attempt and would refuse every one, and the
   *   coins are re-read, so the panel names the coin that would be spent now,
   *   with whatever it carries, and the next click confirms THAT coin.
   */
  private onMintFailed(err: unknown): void {
    if (err instanceof InscribeRevealPendingError) {
      this.revealPending.set(err);
      // Outlives this page: the person may have left before the SDK gave up.
      this.history.strand(err);
      this.revealResendState.set('idle');
      this.revealResendError.set(null);
    }
    if (err instanceof InscribeInputError && err.code === 'commit-outcome-unknown' && err.details['kept'] === false && err.signedPair) {
      this.history.offerToCopy(err.signedPair.reveal);
    }
    if (isFundingSelectionChangedError(err)) {
      this.fundingReconfirm.set(err.messageParts);
      this.orchestrator.setSelectedUtxo(null);
      void this.orchestrator.refreshUtxos();
    }
    this.cd.markForCheck();
  }

  /**
   * Send the kept reveal again. The commit is already paid for, so this is the
   * cheap half of the recovery and the only one that produces the inscription.
   *
   * A node that already holds the reveal answers `txn-already-in-mempool`,
   * which means the inscription is on its way: a success, the same reading the
   * SDK gives it on its own resend path.
   *
   * Both handlers are attached in the same tick the send promise is created.
   * Called from a zone.js click handler, an `await` attaches its handler a tick
   * later, and zone reports a refused send as an unhandled rejection before it
   * is caught.
   */
  resendReveal(): Promise<void> {
    const pending = this.boxedReveal();
    if (!pending || this.revealResendState() === 'sending' || this.revealResendState() === 'sent') { return Promise.resolve(); }
    if (!this.revealPending()) { this.takenUp.set(pending); }
    this.revealResendState.set('sending');
    this.revealResendError.set(null);
    this.cd.markForCheck();
    return this.transport.sendTransaction(pending.revealHex).then(
      () => {
        this.history.sent(pending);
        this.revealResendState.set('sent');
        this.cd.markForCheck();
      },
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        if (reason.includes('txn-already-in-mempool')) {
          this.history.sent(pending);
          this.revealResendState.set('sent');
        } else {
          this.revealResendState.set('failed');
          this.revealResendError.set(reason);
        }
        this.cd.markForCheck();
      },
    );
  }

  /** The txid of the reveal whose copying failed; its text can be selected instead. */
  readonly copyFailed = signal<string | null>(null);

  copyReveal(reveal: { txid: string; hex: string }): void {
    const failed = (): void => this.copyFailed.set(reveal.txid);
    try {
      navigator.clipboard.writeText(reveal.hex).then(() => { this.history.noteCopied(reveal.txid); this.copyFailed.set(null); }, failed);
    } catch {
      // A browser without a clipboard (a page that is not secure) throws before there is a promise.
      failed();
    }
  }

  private closeRevealBox(): void {
    this.revealPending.set(null);
    this.takenUp.set(null);
    this.revealResendState.set('idle');
    this.revealResendError.set(null);
  }

  inscribeAnother(): void {
    this.fundingReconfirm.set(null);
    this.coinList.open.set(false);
    // A reveal that is not in a mempool yet stays: its commit is paid for and
    // only this reveal can spend it.
    if (this.revealResendState() === 'sent') {
      this.closeRevealBox();
    }
    this.orchestrator.reset();
    // The fee rate in the field stands, so the orchestrator gets it again.
    if (this.cfeeRate.value && this.cfeeRate.valid) { this.orchestrator.setFeeRate(this.cfeeRate.value); }
    this.dropFile();
    this.fileError = '';
    this.mintGateError = '';
    this.mintAttempted = false;
    this.resetMetadata();
    this.inscribeMode = 'file';
    this.delegateId = '';
    this.delegateIdError = '';
    this.noteControl.setValue('ordpool.space');
    this.resetAdvancedOptions();
    this.batchMode = false;
    this.endBatchReads();
    this.batchFiles = [];
    this.batchParentRows = [];
    this.batchError = '';
    this.orchestrator.setBatch(null);
    this.cd.detectChanges();
  }

  /**
   * Reset the single-inscription Advanced options (title, traits, gallery,
   * metaprotocol, postage, commit-fee, rare-sat) to their defaults so they
   * never ride from one file onto the next, an inscription is immutable, so
   * stale cross-file trait/gallery/postage/sat state must not leak.
   */
  private resetAdvancedOptions(): void {
    this.titleControl.setValue('');
    this.traitRows = [];
    this.galleryRows = [];
    this.galleryExistence.clear();
    this.metaprotocolControl.setValue('');
    this.postageControl.setValue(INSCRIBE_POSTAGE_SATS);
    this.postageDisplay = String(INSCRIBE_POSTAGE_SATS);
    this.commitFeeRateControl.setValue(null);
    this.dropRareSats();
  }
}
/* jscpd:ignore-end */
