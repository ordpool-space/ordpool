import { Component, OnInit, ChangeDetectionStrategy, OnDestroy, ChangeDetectorRef, Input, Output, EventEmitter } from '@angular/core';
import { StateService } from '../../../services/state.service';
import { Observable, combineLatest, Subscription } from 'rxjs';
import { Recommendedfees } from '../../../interfaces/websocket.interface';
import { feeLevels } from '../../../app.constants';
import { map, startWith, tap } from 'rxjs/operators';
import { ThemeService } from '../../../services/theme.service';
import { shownFeeRate } from '../shown-fee-rate';
import { FEE_TIER_LABELS, FeeTierKey, FeeTierLabel, feeTierMarkerPosition, matchFeeTiers, parseFeeRateInput } from 'ordpool-sdk';

@Component({
  selector: 'app-ordpool-fees-box-clickable',
  templateUrl: './ordpool-fees-box-clickable.component.html',
  styleUrls: ['./ordpool-fees-box-clickable.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class OrdpoolFeesBoxClickableComponent implements OnInit, OnDestroy {
  isLoading$: Observable<boolean>;
  recommendedFees$: Observable<Recommendedfees>;
  themeSubscription: Subscription;
  gradient = 'linear-gradient(to right, var(--skeleton-bg), var(--skeleton-bg))';
    fees: Recommendedfees;

  /** The clicked segment's rate, as the segment shows it ({@link shownFeeRate}). */
  @Output()
  feeClicked = new EventEmitter<number>();

  emitFee(fee: number): void {
    this.feeClicked.emit(shownFeeRate(fee));
  }

  /** The four segments' names, slowest first: the SDK's FEE_TIER_LABELS, the words every family page shows. */
  readonly labels = FEE_TIER_LABELS.map((tier) => tier.label);

  /** What each tier's rate means, by the recommendation it reads. */
  private static readonly TOOLTIPS: Record<FeeTierLabel['key'], string> = {
    economyFee: 'Either 2x the minimum, or the Low Priority rate (whichever is lower)',
    hourFee: 'Usually places your transaction in between the second and third mempool blocks',
    halfHourFee: 'Usually places your transaction in between the first and second mempool blocks',
    fastestFee: 'Places your transaction in the first mempool block',
  };

  /**
   * The fee field's text as typed. The segment whose shown rate equals it is
   * selected, two equal segments together, and the marker under the bar shows
   * where it lies (HQ FORM-CONCEPT.md, "Fee rate"). Read with the SDK's
   * `parseFeeRateInput`, so "1,5" and "1.5" are the same rate.
   */
  @Input()
  fieldText: string | null = null;

  /** The four segments, slowest first: their name, the rate its tier's `key` names, what the rate means, and whether the field's rate selects it. */
  segments(fees: Recommendedfees): { label: string; rate: number; tooltip: string; selected: boolean }[] {
    const selected: FeeTierKey[] = matchFeeTiers(parseFeeRateInput(this.fieldText ?? ''), fees);
    return FEE_TIER_LABELS.map((tier) => ({
      label: tier.label,
      rate: fees[tier.key],
      tooltip: OrdpoolFeesBoxClickableComponent.TOOLTIPS[tier.key],
      selected: selected.includes(tier.key),
    }));
  }

  /**
   * Where the marker shows the field's rate on the gradient under the bar,
   * 0 (left edge) to 1 (right edge), between the segments too; null hides it
   * (the SDK's `feeTierMarkerPosition`).
   */
  markerPosition(fees: Recommendedfees): number | null {
    return feeTierMarkerPosition(parseFeeRateInput(this.fieldText ?? ''), fees);
  }

  /**
   * The segments by name, so a change-detection pass keeps the same buttons
   * (segments() builds new objects each pass) and a click never lands on a
   * button that was just replaced.
   */
  trackSegment(_: number, seg: { label: string }): string {
    return seg.label;
  }

  /** Where segment `i` sits in the one gradient that runs across the bar. */
  stripPosition(i: number): string {
    return `${(i * 100) / (this.labels.length - 1)}% 0`;
  }

  constructor(
    private stateService: StateService,
    private themeService: ThemeService,
    private cd: ChangeDetectorRef,
  ) { }

  ngOnInit(): void {
    this.isLoading$ = combineLatest(
      this.stateService.isLoadingWebSocket$.pipe(startWith(false)),
      this.stateService.loadingIndicators$.pipe(startWith({ mempool: 0 })),
    ).pipe(map(([socket, indicators]) => {
      return socket || (indicators.mempool != null && indicators.mempool !== 100);
    }));
    this.recommendedFees$ = this.stateService.recommendedFees$
      .pipe(
        tap((fees) => {
          this.fees = fees;
          this.setFeeGradient();
        }
      )
    );
    this.themeSubscription = this.themeService.themeState$.subscribe(() => {
      this.setFeeGradient();
    })
  }

  setFeeGradient() {
    // themeState$ is a BehaviorSubject and emits synchronously on
    // subscribe, which happens in ngOnInit BEFORE recommendedFees$
    // has delivered its first value. At that point `this.fees` is
    // still undefined and reading `.minimumFee` throws. Bail out;
    // the first recommendedFees$ emission re-runs this with the
    // right data.
    if (!this.fees) { return; }
    let feeLevelIndex = feeLevels.slice().reverse().findIndex((feeLvl) => this.fees.minimumFee >= feeLvl);
    feeLevelIndex = feeLevelIndex >= 0 ? feeLevels.length - feeLevelIndex : feeLevelIndex;
    const startColor = '#' + (this.themeService.mempoolFeeColors[feeLevelIndex - 1] || this.themeService.mempoolFeeColors[this.themeService.mempoolFeeColors.length - 1]);

    feeLevelIndex = feeLevels.slice().reverse().findIndex((feeLvl) => this.fees.fastestFee >= feeLvl);
    feeLevelIndex = feeLevelIndex >= 0 ? feeLevels.length - feeLevelIndex : feeLevelIndex;
    const endColor = '#' + (this.themeService.mempoolFeeColors[feeLevelIndex - 1] || this.themeService.mempoolFeeColors[this.themeService.mempoolFeeColors.length - 1]);

    this.gradient = `linear-gradient(to right, ${startColor}, ${endColor})`;

    this.cd.markForCheck();
  }

  ngOnDestroy(): void {
    this.themeSubscription.unsubscribe();
  }
}
