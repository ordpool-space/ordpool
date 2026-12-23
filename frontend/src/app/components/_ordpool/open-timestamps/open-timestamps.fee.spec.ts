/**
 * @test-kind component
 * Real:   the page with its template, the live rate, the SDK's formats
 * Faked:  the backend's lists, mempool's price feed
 * Proves: every fee in the list of recent commits carries its fiat half at today's rate, and stands in sats without one
 */
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { OrdpoolApiService } from '@app/services/ordinals/ordpool-api.service';
import { SeoService } from '@app/services/seo.service';
import { StateService } from '@app/services/state.service';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { OtsStoreService } from '../ots-stamp-verify/ots-store.service';
import { OpenTimestampsComponent } from './open-timestamps.component';

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStub implements PipeTransform { transform(v: string): string { return v; } }

it('the recent commits show each fee with its fiat half once there is a rate', () => {
  const conversions$ = new BehaviorSubject<Record<string, number> | null>(null);
  const row = (n: number, fee: number) => ({ txid: String(n).repeat(64), calendar: 'alice', merkleRoot: 'b'.repeat(64), blockheight: 948_192, fee, feerate: '0.68' });
  const nothing = { setTitle: jest.fn(), resetTitle: jest.fn(), setDescription: jest.fn(), resetDescription: jest.fn() };
  TestBed.configureTestingModule({
    declarations: [OpenTimestampsComponent, RelativeUrlStub, ShortenStringPipe],
    providers: [
      { provide: OrdpoolApiService, useValue: { getOtsCalendars$: () => of([]), getOtsRecent$: () => of([row(1, 159), row(2, 15_900)]) } },
      { provide: SeoService, useValue: nothing },
      { provide: OtsStoreService, useValue: { localStorageAvailable: true } },
      { provide: StateService, useValue: { network: '', fiatCurrency$: of('USD'), conversions$ } },
    ],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(OpenTimestampsComponent);
  const fees = (): string[] => {
    fixture.detectChanges();
    return Array.from(fixture.nativeElement.querySelectorAll('[data-testid="ots-recent-fee"]') as NodeListOf<HTMLElement>, (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
  };
  expect(fees()).toEqual(['159 sats', '15 900 sats']);
  conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 100_000 });
  expect(fees()).toEqual(['159 sats ($0.16)', '15 900 sats ($15.90)']);
});
