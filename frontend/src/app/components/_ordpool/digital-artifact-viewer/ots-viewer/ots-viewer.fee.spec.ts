/**
 * @test-kind component
 * Real:   the panel with its template, the rate of a block and the live one, the SDK's formats
 * Faked:  the backend's row, mempool's prices
 * Proves: the calendar's fee carries the fiat half at the rate mempool's rows use (its block's where the site has block prices, else the live one), and stands in sats without a rate
 */
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { OrdpoolApiService } from '@app/services/ordinals/ordpool-api.service';
import { PriceService } from '@app/services/price.service';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { OtsViewerComponent } from './ots-viewer.component';
import { ORDPOOL_FORMAT_PIPES } from '../../formats.pipe';
import { OrdpoolMomentComponent } from '../../moment.component';

const BLOCK_TIME = 1_778_100_000;

describe('the fee in the OpenTimestamps panel', () => {
  let getBlockPrice$: jest.Mock;

  function fee(row: object, module = 'mempool'): string {
    TestBed.configureTestingModule({
      imports: [...ORDPOOL_FORMAT_PIPES, OrdpoolMomentComponent],
      declarations: [OtsViewerComponent, RelativeUrlPipe],
      providers: [
        { provide: OrdpoolApiService, useValue: { getOtsTx$: () => of({ txid: 'a'.repeat(64), calendar: 'alice', merkleRoot: 'b'.repeat(64), firstSeenAt: null, confirmedAt: null, fee: 15_900, feerate: '0.68', ...row }) } },
        { provide: PriceService, useValue: { getBlockPrice$ } },
        { provide: StateService, useValue: { network: '', env: { ROOT_NETWORK: '', BASE_MODULE: module, HISTORICAL_PRICE: true }, fiatCurrency$: of('USD'), conversions$: of({ time: Math.floor(Date.now() / 1000), USD: 100_000 }) } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(OtsViewerComponent);
    fixture.componentRef.setInput('txid', 'a'.repeat(64));
    fixture.detectChanges();
    return (fixture.nativeElement.querySelector('[data-testid="ots-fee"]').textContent as string).replace(/\s+/g, ' ').trim();
  }

  beforeEach(() => { getBlockPrice$ = jest.fn(() => of({ price: { USD: 50_000 }, exchangeRates: {} })); });

  it("uses the block's rate once it is in one", () => {
    expect(fee({ blocktime: BLOCK_TIME, blockheight: 948_192 })).toBe('15 900 sats ($7.95), 0.68 sat/vB');
    expect(getBlockPrice$.mock.calls).toEqual([[BLOCK_TIME, true, 'USD']]);
  });

  it("uses the live rate on ordpool.space, as mempool's rows there do", () => {
    expect(fee({ blocktime: BLOCK_TIME }, 'ordpool')).toBe('15 900 sats ($15.90), 0.68 sat/vB');
  });

  it('uses the live rate before that', () => {
    expect(fee({ blocktime: null })).toBe('15 900 sats ($15.90), 0.68 sat/vB');
    expect(getBlockPrice$).not.toHaveBeenCalled();
  });

  it('stands in sats when the block has no price', () => {
    getBlockPrice$.mockReturnValue(of(undefined));
    expect(fee({ blocktime: BLOCK_TIME })).toBe('15 900 sats, 0.68 sat/vB');
  });

  it('stands in sats when the price cannot be loaded, and the console says why', () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    getBlockPrice$.mockReturnValue(throwError(() => new Error('503')));
    expect(fee({ blocktime: BLOCK_TIME })).toBe('15 900 sats, 0.68 sat/vB');
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });
});
