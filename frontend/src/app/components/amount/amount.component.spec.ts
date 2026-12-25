import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, ReplaySubject } from 'rxjs';

import { AmountComponent } from './amount.component';
import { AmountShortenerPipe } from '@app/shared/pipes/amount-shortener.pipe';
import { FiatCurrencyPipe } from '@app/shared/pipes/fiat-currency.pipe';
import { StateService } from '@app/services/state.service';

// Why a rendered test, not a pipe test: the block total-fee cells drive
// app-amount with [forceSats] + a digitsInfo, and app-amount prints the WHOLE
// sats number only at digitsInfo '1.8-8'; at any other value its sats branch
// abbreviates through amountShortener ("45.0k sats"). Only the rendered DOM
// proves which form a given digitsInfo produces.
@Component({
  standalone: false,
  template: `<app-amount [satoshis]="sats" [forceSats]="force" [digitsInfo]="digits" [noFiat]="true"></app-amount>`,
})
class HostComponent {
  sats = 45_000;
  force = true;
  digits = '1.8-8';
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
      imports: [CommonModule],
      declarations: [HostComponent, AmountComponent, AmountShortenerPipe, FiatCurrencyPipe],
      providers: [{ provide: StateService, useClass: StubStateService }],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
  });

  function render(): string {
    fixture.detectChanges();
    return (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ').trim();
  }

  it('shows the WHOLE sats amount at 1.8-8 (the table form), not the abbreviation', () => {
    host.sats = 45_000; host.force = true; host.digits = '1.8-8';
    const t = render();
    expect(t).toMatch(/45[,.\u00a0 ]?000/); // full number, whatever the locale grouping
    expect(t).toContain('sats');
    expect(t).not.toMatch(/\bk\b|\dk\b/i); // never amountShortener's "45k"/"45.0k"
  });

  it('49 999 sats renders in full at the table form, never "50.0k"', () => {
    host.sats = 49_999; host.force = true; host.digits = '1.8-8';
    const t = render();
    expect(t).toMatch(/49[,.\u00a0 ]?999/);
    expect(t).not.toMatch(/50\.?0?\s*k/i);
  });

  it('abbreviates at 1.2-3 (the narrow cube and mempool-strip form)', () => {
    host.sats = 45_000; host.force = true; host.digits = '1.2-3';
    const t = render();
    expect(t).toMatch(/45(\.0)?k/i); // amountShortener short form
    expect(t).toContain('sats');
  });
});
