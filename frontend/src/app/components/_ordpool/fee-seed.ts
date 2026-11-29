/**
 * The fee field's first value: the first fee recommendation, applied once and
 * never under the cursor. While the field has focus the recommendation waits;
 * on blur it applies only if nobody set a rate. A rate the person typed or
 * picked from the fee bar always wins, before or after the recommendation.
 */
export class FeeSeed {
  private done = false;
  private focused = false;
  private pending: number | null = null;

  constructor(private readonly apply: (rate: number) => void) {}

  /** A fee recommendation arrived. Applied now unless the field has focus or a rate is set. */
  offer(rate: number): void {
    if (this.done) { return; }
    if (this.focused) {
      this.pending = rate;
      return;
    }
    this.seed(rate);
  }

  /** The fee field gained focus: hold any recommendation until it is left. */
  focus(): void {
    this.focused = true;
  }

  /** The fee field lost focus: apply a held recommendation if nobody set a rate. */
  blur(): void {
    this.focused = false;
    if (this.pending !== null) { this.seed(this.pending); }
  }

  /** The person typed a rate or picked one from the fee bar: no recommendation replaces it. */
  userSet(): void {
    this.done = true;
    this.pending = null;
  }

  private seed(rate: number): void {
    if (this.done) { return; }
    this.done = true;
    this.pending = null;
    this.apply(rate);
  }
}
