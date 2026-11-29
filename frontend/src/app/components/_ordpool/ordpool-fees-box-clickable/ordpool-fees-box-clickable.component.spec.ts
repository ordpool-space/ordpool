import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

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
            recommendedFees$: of({ fastestFee: 6.007, halfHourFee: 4.855, hourFee: 3.333, economyFee: 0.2, minimumFee: 0.1 }),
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
