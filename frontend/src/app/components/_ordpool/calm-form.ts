import { computed, Signal, signal } from '@angular/core';
import { CandidateFeeRow, formatFiatAmount, formatSatsWithFiat, CoinCardContentLine, CoinCardView, coinCardView, DroppedSelection, droppedPickLine, FundingNoticeOptions, FundingNoticePick, FundingNoticeView, fundingNoticeView, FundingRecommendationStatus, LandingRefusal, outpointKey, toAssetDetail, TxnOutput, usesSingleAddress, UtxoScanBucket, UtxoScanState, WalletInfo } from 'ordpool-sdk';
import type { FiatRate } from './fiat-available';

/**
 * A custody caveat split for a form: its first sentence is the one muted line
 * a person sees, the rest opens behind "Why?" (HQ FORM-CONCEPT.md, one line in
 * the notice box). The SDK text is shown unchanged, only split.
 */
export function splitCaveat(full: string): { first: string; rest: string } {
  const end = full.indexOf('. ');
  return end === -1 ? { first: full, rest: '' } : { first: full.slice(0, end + 1), rest: full.slice(end + 2) };
}

/**
 * Whether the coin list is shown: once the person opens it ("Change", "See
 * your coins", a notice's action), and by itself while the funding needs a
 * deliberate pick (the `warning` state of a form's funding CTA).
 */
export class CoinListState {
  readonly open = signal(false);
  readonly shown: Signal<boolean>;

  constructor(needsPick: () => boolean) {
    this.shown = computed(() => this.open() || needsPick());
  }

  toggle(): void { this.open.update((open) => !open); }

  show(): void { this.open.set(true); }
}


/**
 * The SDK's line for a pick it set aside. Every reason is named, so one the
 * SDK adds fails the build here instead of leaving the notice empty.
 */
export function droppedLineOf(dropped: Pick<DroppedSelection, 'reason'>): string | null {
  switch (dropped.reason) {
    case 'gone':
    case 'below-requirement':
    case 'contents-changed':
    case 'not-scanned':
    case 'scan-failed':
      return droppedPickLine(dropped);
  }
  const _exhaustive: never = dropped.reason;
  return _exhaustive;
}

/** A coin-list row as both forms build it: the coin, its scan, the bucket it reads as, and whether the SDK's simulation says it can fund the action at this rate. */
export interface CoinRow {
  paymentOutput: TxnOutput;
  scan: UtxoScanState;
  bucket: UtxoScanBucket;
  available: boolean;
}

/** The snapshot fields a coin card reads; both orchestrators' snapshots have them. */
export interface CoinCardSnapshot {
  feeRate: number | null;
  fundingRecommendation: {
    status: FundingRecommendationStatus;
    recommended: { txid: string; vout: number } | null;
    candidates: ReadonlyArray<{ txid: string; vout: number; landingRefusal?: LandingRefusal | null }>;
  };
  /** False when the recommended coin is refused outright by the landing check: it then carries no "Recommended" or "Best fit". */
  recommendedUsable: boolean;
  resolvedFundingUtxo: { txid: string; vout: number } | null;
}

/**
 * Every string of a coin card, from the SDK's `coinCardView` (HQ FORM-CONCEPT.md,
 * "Wording comes from the SDK"). The form renders the view verbatim and owns
 * only the layout, the radio and the scan action.
 */
export function coinCardOf(row: CoinRow, snap: CoinCardSnapshot, fee: CandidateFeeRow | null, runeEtchingTxid: (name: string) => string | null, fiat: FiatRate | null): CoinCardView {
  const content = row.scan.kind === 'scanned-with-assets' ? row.scan.content : null;
  return coinCardView(
    {
      txid: row.paymentOutput.txid,
      vout: row.paymentOutput.vout,
      value: row.paymentOutput.value,
      bucket: row.bucket,
      ...(content ? { assets: toAssetDetail(content) } : {}),
      status: { confirmed: row.paymentOutput.status.confirmed },
    },
    {
      feeRate: snap.feeRate,
      // A recommended coin the landing check refuses outright stays the
      // recommendation for want of another, but is never labelled as one.
      recommendation: snap.recommendedUsable ? snap.fundingRecommendation : null,
      pickedOutpoint: snap.resolvedFundingUtxo ? outpointKey(snap.resolvedFundingUtxo) : null,
      // A coin the simulation cannot fund at this rate is the one card that
      // cannot be picked; its fee row says so even before the flow prices it.
      fee: row.available ? fee : { txid: row.paymentOutput.txid, vout: row.paymentOutput.vout, finalFeeSats: null, vsize: null, absorbedSubDustSats: null, unavailableReason: fee?.unavailableReason ?? null, unavailableReasonParts: fee?.unavailableReasonParts },
      runeEtchingTxid,
      // The fee in the page's chosen currency, as the cost line shows it.
      fiat,
    },
  );
}

/**
 * A card's amount label in the two pieces its line may break between: the
 * sats, and their value in parentheses (empty without a rate). The label
 * holds no other break point, so on a narrow phone it would push the card
 * past its column.
 */
export function amountPieces(label: string): [sats: string, value: string] {
  const at = label.indexOf('(');
  return at === -1 ? [label, ''] : [label.slice(0, at), label.slice(at)];
}

/**
 * What the SDK's landing check found on this coin's landing sat (the sat the
 * new inscription or cat would go onto), as the row's mark: its sentence, and
 * whether a checkbox lifts it (`confirm`) or the coin is refused (`hard`).
 * Null for a coin the check passed or did not read: no claim either way.
 */
export function landingMarkOf(row: CoinRow, snap: CoinCardSnapshot): LandingRefusal | null {
  const key = outpointKey(row.paymentOutput);
  return snap.fundingRecommendation.candidates.find((c) => outpointKey(c) === key)?.landingRefusal ?? null;
}

/**
 * A stable test id for one content line of a card, by what it names (the SDK's
 * `parts.kind`) and what it links to: a cat by number, a cat by its sat, a
 * rare sat, an inscription or a rune. The text is the SDK's and is never read.
 */
export function coinLineTestId(line: CoinCardContentLine): string {
  const href = line.href ?? '';
  const kind = line.parts?.kind;
  if (kind === 'cat' && href.includes('/cat/')) return 'utxo-cat-link';
  if (kind === 'cat' && href.includes('/sat/')) return 'utxo-cat-sat-link';
  if (kind === 'rare-sat' && href.includes('/sat/')) return 'utxo-rare-sat-link';
  return 'utxo-content-line';
}

/**
 * Track functions for the coin list and the asset lines: a recompute builds
 * new view objects for the same coins, and an opened list ("12 inscriptions")
 * stays open only while its element does. Two equal lines of one list are
 * told apart by their index.
 */
export const trackCoin = (_index: number, row: CoinRow): string => outpointKey(row.paymentOutput);
export const trackAssetLine = (index: number, line: CoinCardContentLine): string => `${index} ${line.title ?? line.text}`;

/**
 * Every string of the funding notice box, from the SDK's `fundingNoticeView`,
 * for the coin the notice is about, with the wallet's address layout as its
 * muted line. `status` is the funding status the page shows that coin in: on
 * `expert-required` nothing is chosen yet and the heading asks for a choice.
 * Null when that coin is plain bitcoin.
 */
export function noticeFor(pick: FundingNoticePick | null, status: FundingNoticeOptions['status'], wallet: WalletInfo | null | undefined, runeEtchingTxid: (name: string) => string | null): FundingNoticeView | null {
  return fundingNoticeView(pick, {
    status,
    topology: wallet ? (usesSingleAddress(wallet) ? 'one-address-for-everything' : 'separate-payment-address') : undefined,
    runeEtchingTxid,
  });
}

/**
 * An amount with its fiat half in parentheses, "3 000 sats ($1.95)" or
 * "0.05000000 BTC ($3,250.00)", and alone without a rate: for an amount inside
 * a sentence. The SDK decides between sats and bitcoin.
 */
export function moneyOf(rate: FiatRate | null, sats: number): string {
  return formatSatsWithFiat(sats, rate?.rate ?? null, { currency: rate?.currency ?? 'USD' });
}

/**
 * A sat amount in the visitor's currency at the live rate, as every family
 * surface writes it (the SDK's `formatFiatAmount`), or null without a rate:
 * the fiat half is then left out, never guessed.
 */
export function fiatOf(rate: FiatRate | null, sats: number | null | undefined): string | null {
  return rate && sats != null ? formatFiatAmount(sats, rate.rate, { currency: rate.currency }) : null;
}
