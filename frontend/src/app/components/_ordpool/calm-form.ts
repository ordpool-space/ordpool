import { computed, Signal, signal } from '@angular/core';
import { CandidateFeeRow, CoinCardContentLine, CoinCardView, coinCardView, FundingRecommendationStatus, outpointKey, toAssetDetail, TxnOutput, UtxoScanBucket, UtxoScanState } from 'ordpool-sdk';

/** The one sentence every asset notice carries (HQ FORM-CONCEPT.md, the notice box). */
export const ASSET_LEAVE_SENTENCE = 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';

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
export function coinCardOf(row: CoinRow, snap: CoinCardSnapshot, fee: CandidateFeeRow | null, runeEtchingTxid: (name: string) => string | null): CoinCardView {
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
      runeBalances: content?.runes ?? null,
      runeEtchingTxid,
    },
  );
}

/**
 * A stable test id for one content line of a card, by what it links to: a cat
 * by number, a cat by its sat, a rare sat, an inscription or a rune. The text
 * itself is the SDK's and is never read here.
 */
export function coinLineTestId(line: CoinCardContentLine): string {
  const href = line.href ?? '';
  if (href.includes('/cat/')) return 'utxo-cat-link';
  if (href.includes('/sat/')) return line.text.startsWith('Cat') ? 'utxo-cat-sat-link' : 'utxo-rare-sat-link';
  return 'utxo-content-line';
}
