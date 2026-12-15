import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { FEE_TIER_LABELS } from 'ordpool-sdk';

import { OrdpoolFeesBoxClickableComponent } from './ordpool-fees-box-clickable.component';
import { FeeRateComponent } from '../../../shared/components/fee-rate/fee-rate.component';
import { FeeRoundingPipe } from '../../../shared/pipes/fee-rounding/fee-rounding.pipe';
import { StateService } from '../../../services/state.service';
import { ThemeService } from '../../../services/theme.service';

/**
 * A click on a fee bar segment hands the form the rate the segment SHOWS, so
 * the fee field and the segment name the same number (HQ FORM-CONCEPT.md, the
 * fee rate). The rates below need rounding to two decimals, as mainnet's do.
 */
const FEES = { fastestFee: 6.007, halfHourFee: 4.855, hourFee: 3.333, economyFee: 0.2, minimumFee: 0.1 };

describe('OrdpoolFeesBoxClickableComponent', () => {
  let fixture: ComponentFixture<OrdpoolFeesBoxClickableComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [OrdpoolFeesBoxClickableComponent, FeeRateComponent, FeeRoundingPipe],
      providers: [
        FeeRoundingPipe,
        {
          provide: StateService,
          useValue: {
            recommendedFees$: of(FEES),
            isLoadingWebSocket$: of(false),
            loadingIndicators$: of({ mempool: 100 }),
            rateUnits$: of('vb'),
          },
        },
        { provide: ThemeService, useValue: { themeState$: of('default'), mempoolFeeColors: ['557d00'] } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    fixture = TestBed.createComponent(OrdpoolFeesBoxClickableComponent);
    fixture.detectChanges();
  });

  it('each clickable segment emits exactly the rate it shows', () => {
    const emitted: number[] = [];
    fixture.componentInstance.feeClicked.subscribe((rate: number) => emitted.push(rate));
    const tiles = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button[data-testid="fee-tile"]'));
    expect(tiles.length).toBe(4);
    expect(tiles.map((tile) => tile.querySelector('.mint-fee-strip')?.textContent?.trim())).toEqual(['No priority', 'Low', 'Medium', 'High']);

    const shown = tiles.map((tile) => (tile.querySelector('.mint-fee-rate')?.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/ sat\/vB$/, ''));
    expect(shown).toEqual(['0.2', '3.33', '4.86', '6.01']);

    tiles.forEach((tile) => (tile as HTMLButtonElement).click());
    // The fee field renders String(rate) (setFeeRate), so equal strings mean
    // the field reads what the clicked segment reads.
    expect(emitted.map(String)).toEqual(shown);
  });

  // SEAM (load-bearing): the strip names its tiers with the SDK's
  // FEE_TIER_LABELS, the same words cat21.space and cubes show, and each
  // segment shows the recommendation its tier's `key` names.
  it('names each segment and picks its rate from the SDK\'s FEE_TIER_LABELS', () => {
    const tiles = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button[data-testid="fee-tile"]'));
    expect(tiles.map((tile) => tile.querySelector('.mint-fee-strip')?.textContent?.trim())).toEqual(FEE_TIER_LABELS.map((t) => t.label));
    const emitted: number[] = [];
    fixture.componentInstance.feeClicked.subscribe((rate: number) => emitted.push(rate));
    tiles.forEach((tile) => (tile as HTMLButtonElement).click());
    expect(emitted).toEqual(FEE_TIER_LABELS.map((t) => Math.round(FEES[t.key] * 100) / 100));
    expect(fixture.componentInstance.labels).toEqual(FEE_TIER_LABELS.map((t) => t.label));
  });

  // A click must land on a segment that stays in the DOM: rebuilding the four
  // buttons on every change-detection pass detached them under a real click.
  it('keeps the same four segment buttons across change detection', () => {
    const tiles = (): Element[] => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button[data-testid="fee-tile"]'));
    const before = tiles();
    // A real pass over this OnPush view: the component marks itself (as its
    // theme subscription does) and the fixture runs change detection.
    (fixture.componentInstance as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
    fixture.detectChanges();
    const after = tiles();
    expect(after.length).toBe(4);
    after.forEach((tile, i) => expect(tile).toBe(before[i]));
  });
});

/**
 * HQ FORM-CONCEPT.md, "Fee rate": the tile whose shown rate equals the fee
 * field's value is selected (filled, aria-pressed), two equal tiles together,
 * and a marker on the gradient under the bar shows where the field's value
 * lies, between the tiles too. Both follow the field's TEXT, so a typed rate
 * that matches a tile selects it.
 *
 * Seam test, load-bearing: matchFeeTiers and feeTierMarkerPosition are the
 * SDK's (cubes and cat21.space use the same two), this pins that the bar feeds
 * them the field's text through parseFeeRateInput and the live recommendations.
 * Recommendations: api.ordpool.space/api/v1/fees/recommended,
 * 2026-12-12T09:32:21Z (the SDK's fee-tier-marker.spec.ts capture), two pairs
 * of tiers on the same rate.
 */
describe('OrdpoolFeesBoxClickableComponent: selection and marker follow the field', () => {
  const CAPTURED = { fastestFee: 3, halfHourFee: 3, hourFee: 1, economyFee: 1, minimumFee: 1 };
  let fixture: ComponentFixture<OrdpoolFeesBoxClickableComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [OrdpoolFeesBoxClickableComponent, FeeRateComponent, FeeRoundingPipe],
      providers: [
        FeeRoundingPipe,
        {
          provide: StateService,
          useValue: {
            recommendedFees$: of(CAPTURED),
            isLoadingWebSocket$: of(false),
            loadingIndicators$: of({ mempool: 100 }),
            rateUnits$: of('vb'),
          },
        },
        { provide: ThemeService, useValue: { themeState$: of('default'), mempoolFeeColors: ['557d00'] } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    fixture = TestBed.createComponent(OrdpoolFeesBoxClickableComponent);
    fixture.detectChanges();
  });

  const type = (text: string | null): void => {
    fixture.componentRef.setInput('fieldText', text);
    fixture.detectChanges();
  };
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const pressed = (): string[] => Array.from(el().querySelectorAll('button[data-testid="fee-tile"]'))
    .map((tile) => tile.getAttribute('aria-pressed') ?? '');
  const active = (): boolean[] => Array.from(el().querySelectorAll('button[data-testid="fee-tile"]'))
    .map((tile) => tile.classList.contains('active'));
  const marker = (): string | null => {
    const m = el().querySelector<HTMLElement>('[data-testid="fee-marker"]');
    return m ? m.style.getPropertyValue('--marker-at') : null;
  };

  it('a typed rate equal to a pair selects both tiles; the marker sits between them', () => {
    type('1');
    expect(pressed()).toEqual(['true', 'true', 'false', 'false']);
    expect(active()).toEqual([true, true, false, false]);
    expect(marker()).toBe('0.25');
  });

  it('the fast pair selects both fast tiles, the marker between them', () => {
    type('3');
    expect(pressed()).toEqual(['false', 'false', 'true', 'true']);
    expect(marker()).toBe('0.75');
  });

  it('a rate between the tiles selects none; the marker shows where it lies', () => {
    type('2');
    expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
    expect(marker()).toBe('0.5');
  });

  it('a comma rate reads like a dot rate', () => {
    type('1,0');
    expect(pressed()).toEqual(['true', 'true', 'false', 'false']);
  });

  it('text under the relay floor selects none and places the marker at the left edge', () => {
    type('0,05');
    expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
    expect(marker()).toBe('0');
  });

  it('an empty or unreadable field selects none and hides the marker', () => {
    type('');
    expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
    expect(marker()).toBeNull();
    type('abc');
    expect(marker()).toBeNull();
  });
});
