import { computed, Signal, signal } from '@angular/core';
import { CandidateFeeRow, formatFiatAmount, CoinCardContentLine, CoinCardView, coinCardView, FundingNoticePick, FundingNoticeView, fundingNoticeView, FundingRecommendationStatus, outpointKey, toAssetDetail, TxnOutput, usesSingleAddress, UtxoScanBucket, UtxoScanState, WalletInfo } from 'ordpool-sdk';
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
  fundingRecommendation: { status: FundingRecommendationStatus; recommended: { txid: string; vout: number } | null };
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
      recommendation: snap.fundingRecommendation,
      pickedOutpoint: snap.resolvedFundingUtxo ? outpointKey(snap.resolvedFundingUtxo) : null,
      // A coin the simulation cannot fund at this rate is the one card that
      // cannot be picked; its fee row says so even before the flow prices it.
      fee: row.available ? fee : { txid: row.paymentOutput.txid, vout: row.paymentOutput.vout, finalFeeSats: null, vsize: null, absorbedSubDustSats: null, unavailableReason: fee?.unavailableReason ?? null },
      runeEtchingTxid,
      // The fee in the page's chosen currency, as the cost line shows it.
      fiat,
    },
  );
}

/**
 * A stable test id for one content line of a card, by what it links to: a cat
 * by number, a cat by its sat, a rare sat, an inscription or a rune. A cat and
 * a rare sat both link a cat21.space sat page, and the SDK's line carries no
 * kind, so those two are told apart by the SDK's words: a cat line counts cats
 * ("A cat, number unknown", "2 cats, numbers unknown").
 */
export function coinLineTestId(line: CoinCardContentLine): string {
  const href = line.href ?? '';
  if (href.includes('/cat/')) return 'utxo-cat-link';
  if (href.includes('/sat/')) return /\bcats?\b/.test(line.text) ? 'utxo-cat-sat-link' : 'utxo-rare-sat-link';
  return 'utxo-content-line';
}

/**
 * Every string of the funding notice box, from the SDK's `fundingNoticeView`,
 * for the coin the notice is about, with the wallet's address layout as its
 * muted line. Null when that coin is plain bitcoin.
 */
export function noticeFor(pick: FundingNoticePick | null, wallet: WalletInfo | null | undefined, runeEtchingTxid: (name: string) => string | null): FundingNoticeView | null {
  return fundingNoticeView(pick, {
    topology: wallet ? (usesSingleAddress(wallet) ? 'one-address-for-everything' : 'separate-payment-address') : undefined,
    runeEtchingTxid,
  });
}

/**
 * A sat amount in the visitor's currency at the live rate, as every family
 * surface writes it (the SDK's `formatFiatAmount`), or null without a rate:
 * the fiat half is then left out, never guessed.
 */
export function fiatOf(rate: FiatRate | null, sats: number | null | undefined): string | null {
  return rate && sats != null ? formatFiatAmount(sats, rate.rate, { currency: rate.currency }) : null;
}
