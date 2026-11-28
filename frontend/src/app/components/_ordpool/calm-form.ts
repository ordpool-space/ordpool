import { computed, Signal, signal } from '@angular/core';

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

/** Whether a coin card is the coin a form will spend (the SDK's `resolvedFundingUtxo`): its radio is checked. */
export function spends(coin: { txid: string; vout: number } | null | undefined, row: { paymentOutput: { txid: string; vout: number } }): boolean {
  return !!coin && coin.txid === row.paymentOutput.txid && coin.vout === row.paymentOutput.vout;
}
