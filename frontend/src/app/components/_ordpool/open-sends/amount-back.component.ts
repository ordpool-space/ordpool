import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { AmountBackError, AmountBackPreview, AssetConsent, consentGiven, COST_LINE_LABELS, feeRateInputError, GET_AMOUNT_BACK, LEDGER_LABELS, OpenSend, parseFeeRateInput, shortenIdentifier } from 'ordpool-sdk';
import { defer, EMPTY, expand, map, Observable, switchMap, take, timer } from 'rxjs';
import { StateService } from '../../../services/state.service';
import { moneyOf } from '../calm-form';
import { FeeSeed } from '../fee-seed';
import { fiatRate$ } from '../fiat-available';
import { shownFeeRate } from '../shown-fee-rate';
import { OpenSendsService } from './open-sends.service';

/** The coin is read again for every fee rate, so typing one has to pause first. */
export const ASK_AFTER_TYPING_MS = 300;
/** A coin that could not be read is asked for again after this long. */
export const READ_AGAIN_AFTER_MS = 15_000;

/** What the way back brings at one fee rate. `view` is null when the entry has no amount to get back. */
interface Asked { id: string; rate: number; view: AmountBackPreview | null }

/**
 * "Get the amount back" of one entry: what arrives at which address, what the
 * miners get and at which fee rate, what has to be confirmed first, and the
 * button. The amount and every sentence are the SDK's, which reads the coin
 * once more after the click.
 */
@Component({
  selector: 'app-amount-back',
  templateUrl: './amount-back.component.html',
  styleUrls: ['./amount-back.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AmountBackComponent {
  readonly entry = input.required<OpenSend>();

  private readonly sends = inject(OpenSendsService).sends;
  private readonly state = inject(StateService);
  private readonly rate = toSignal(fiatRate$(this.state), { initialValue: null });

  readonly button = GET_AMOUNT_BACK;
  readonly youReceive = COST_LINE_LABELS.receive;
  readonly networkFee = LEDGER_LABELS.networkFee;
  readonly short = (id: string): string => shortenIdentifier(id);
  readonly money = (sats: number): string => moneyOf(this.rate(), sats);

  /** The fee field's text as typed. */
  readonly feeText = signal('');
  readonly feeSeed = new FeeSeed((rate) => this.feeText.set(String(rate)));
  private readonly feeRate = computed(() => parseFeeRateInput(this.feeText()));
  /** Before the first recommendation the empty field is no mistake of the person's. */
  readonly feeError = computed(() => (this.isFeeSet() ? feeRateInputError(this.feeRate()) : null));
  private readonly isFeeSet = signal(false);

  private readonly question = computed(() => {
    const rate = this.feeRate();
    return { id: this.entry().id, rate: rate !== null && feeRateInputError(rate) === null ? rate : null, round: this.round() };
  }, { equal: (a, b) => a.id === b.id && a.rate === b.rate && a.round === b.round });
  /** Raised to read the coin once more after a click that did not go through. */
  private readonly round = signal(0);

  private readonly asked = signal<Asked | null>(null);
  /** The answer for the fee rate in the field, undefined until there is one. */
  readonly preview = computed((): AmountBackPreview | null | undefined => {
    const [asked, { id, rate }] = [this.asked(), this.question()];
    return asked && asked.id === id && asked.rate === rate ? asked.view : undefined;
  });
  readonly isChecking = computed(() => this.preview() === undefined && this.question().rate !== null);

  private readonly consents = signal<readonly AssetConsent[]>([]);
  readonly isSending = signal(false);
  readonly failure = signal<string | null>(null);
  /** What went wrong at the click, unless the line above says the same by now. */
  readonly shownFailure = computed(() => (this.failure() === this.preview()?.blocked ? null : this.failure()));

  readonly canSend = computed(() => {
    const view = this.preview();
    if (!view || view.blocked !== null || this.isSending()) { return false; }
    return view.assetConsentRequest === null || consentGiven(view.assetConsentRequest, this.consents());
  });

  constructor() {
    this.state.recommendedFees$.pipe(take(1), takeUntilDestroyed()).subscribe(({ fastestFee }) => this.feeSeed.offer(shownFeeRate(fastestFee)));
    toObservable(this.question).pipe(
      switchMap(({ id, rate }) => (rate === null ? EMPTY : timer(ASK_AFTER_TYPING_MS).pipe(
        switchMap(() => this.read(id, rate)),
        // Only reading the coin can turn out better by itself. A fee that is too high needs another rate, and too little stays too little.
        expand(({ view }) => (view?.blockedBy === 'unread' ? timer(READ_AGAIN_AFTER_MS).pipe(switchMap(() => this.read(id, rate))) : EMPTY)),
      ))),
      takeUntilDestroyed(),
    ).subscribe((asked) => this.asked.set(asked));
    inject(DestroyRef).onDestroy(() => { this.isGone = true; });
  }
  private isGone = false;

  private read(id: string, rate: number): Observable<Asked> {
    return defer(() => this.sends.previewAmountBack(id, rate)).pipe(map((view) => {
      if (view?.blockedBy === 'unread') { console.error('[amount back] the coin could not be read:', view.lastError); }
      return { id, rate, view };
    }));
  }

  setFeeText(text: string): void {
    this.feeSeed.userSet();
    this.isFeeSet.set(true);
    this.feeText.set(text);
    this.failure.set(null);
  }

  setConsents(consents: AssetConsent[]): void { this.consents.set(consents); }

  /** Once it is out, or nobody knows, the entry itself says so and this goes. */
  async getBack(): Promise<void> {
    const { rate } = this.question();
    if (!this.canSend() || rate === null) { return; }
    this.isSending.set(true);
    this.failure.set(null);
    try {
      await this.sends.getAmountBack(this.entry().id, rate, this.consents());
    } catch (err) {
      console.error('[amount back] the amount did not go back:', err);
      if (this.isGone) { return; }
      if (!(err instanceof AmountBackError)) { throw err; }
      this.failure.set(err.userMessage);
      this.round.update((n) => n + 1);
    } finally {
      this.isSending.set(false);
    }
  }
}
