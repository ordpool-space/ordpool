import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, ReplaySubject } from 'rxjs';

import { AmountComponent } from './amount.component';
import { AmountShortenerPipe } from '@app/shared/pipes/amount-shortener.pipe';
import { FiatCurrencyPipe } from '@app/shared/pipes/fiat-currency.pipe';
import { OrdpoolCountPipe } from '@components/_ordpool/formats.pipe';
import { StateService } from '@app/services/state.service';

// Why a rendered test, not a pipe test: the block total-fee cells drive
// app-amount with [forceSats] + a digitsInfo, and app-amount prints the WHOLE
// sats number only at digitsInfo '1.8-8'; at any other value its sats branch
// abbreviates through amountShortener ("45.0k sats"). At 1.8-8 the whole number
// is grouped with no-break spaces through ordpoolCount (FAMILY_UX.md: sats read
// "468 402 609 sats"). Only the rendered DOM proves which form a digitsInfo
// produces and that the separator is really U+00A0, not a comma or a space.
const NBSP = '\u00a0';

@Component({
  standalone: false,
  template: `<app-amount [satoshis]="sats" [forceSats]="force" [digitsInfo]="digits" [addPlus]="plus" [noFiat]="true"></app-amount>`,
})
class HostComponent {
  sats = 45_000;
  force = true;
  digits = '1.8-8';
  plus = false;
}

class StubStateService {
  fiatCurrency$ = new BehaviorSubject<string>('USD');
  viewAmountMode$ = new BehaviorSubject<'btc' | 'sats' | 'fiat'>('btc');
  conversions$ = new ReplaySubject<Record<string, number>>(1);
  networkChanged$ = new ReplaySubject<string>(1);
  constructor() {
    this.conversions$.next({});
    this.networkChanged$.next('');
  }
}

describe('AmountComponent rendered sats text', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CommonModule, OrdpoolCountPipe],
      declarations: [HostComponent, AmountComponent, AmountShortenerPipe, FiatCurrencyPipe],
      providers: [{ provide: StateService, useClass: StubStateService }],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
  });

  // Raw text: strip only the bidi mark the template prepends (&lrm;, U+200E);
  // keep the no-break space (U+00A0) so the separator can be asserted exactly.
  // A \s-collapsing normaliser would turn the nbsp into a plain space and hide
  // the very thing under test.
  function renderRaw(): string {
    fixture.detectChanges();
    return (fixture.nativeElement.textContent as string).replace(/\u200e/g, '');
  }

  it('shows the WHOLE sats amount at 1.8-8, grouped with a no-break space', () => {
    host.sats = 45_000; host.force = true; host.digits = '1.8-8';
    const t = renderRaw();
    expect(t).toContain(`45${NBSP}000`); // exactly U+00A0, never a comma or a plain space
    expect(t).not.toContain('45,000');
    expect(t).toContain('sats');
    expect(t).not.toMatch(/\dk/i); // never amountShortener's "45k"/"45.0k"
  });

  it('49 999 renders in full with the no-break space, never "50.0k"', () => {
    host.sats = 49_999; host.force = true; host.digits = '1.8-8';
    const t = renderRaw();
    expect(t).toContain(`49${NBSP}999`);
    expect(t).not.toMatch(/50\.?0?\s*k/i);
  });

  it('a negative amount keeps the no-break space and its minus, no plus', () => {
    host.sats = -45_000; host.force = true; host.digits = '1.8-8'; host.plus = true;
    const t = renderRaw();
    expect(t).toContain(`-45${NBSP}000`);
    expect(t).not.toContain('+');
  });

  it('addPlus prefixes a non-negative amount with "+"', () => {
    host.sats = 45_000; host.force = true; host.digits = '1.8-8'; host.plus = true;
    expect(renderRaw()).toContain(`+45${NBSP}000`);
  });

  it('zero renders as "0", not blank and not a dash', () => {
    host.sats = 0; host.force = true; host.digits = '1.8-8'; host.plus = false;
    const t = renderRaw();
    expect(t).toMatch(/(^|[^\d])0([^\d]|$)/); // a bare 0
    expect(t).toContain('sats');
  });

  it('a missing amount renders nothing for the number, never NaN', () => {
    host.sats = undefined as unknown as number; host.force = true; host.digits = '1.8-8';
    const t = renderRaw();
    expect(t).not.toContain('NaN');
    expect(t).not.toContain('undefined');
    expect(t).toContain('sats'); // the unit still shows; the number is simply absent
  });

  it('abbreviates at 1.2-3 (the narrow cube and mempool-strip form)', () => {
    host.sats = 45_000; host.force = true; host.digits = '1.2-3';
    const t = renderRaw();
    expect(t).toMatch(/45(\.0)?k/i); // amountShortener short form
    expect(t).toContain('sats');
  });
});
