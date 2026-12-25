import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';

jest.mock('ordpool-sdk', () => ({ parseOrdJson: jest.requireActual('ordpool-sdk/rune').parseOrdJson }));

import { RunestoneIdToTextComponent } from './runestone-id-to-text.component';
import { OrdApiService, RuneLookup } from '../../../../services/ordinals/ord-api.service';

function render(lookup: () => Observable<RuneLookup>): HTMLElement {
  TestBed.configureTestingModule({
    declarations: [RunestoneIdToTextComponent],
    providers: [{ provide: OrdApiService, useValue: { getRuneLookup: lookup } }],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(RunestoneIdToTextComponent);
  fixture.componentInstance.runeId = { block: 840000, tx: 65 };
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('RunestoneIdToTextComponent', () => {
  it('shows the bare id, not an endless loader, when ord does not answer (mapping B-09)', () => {
    const root = render(() => throwError(() => new HttpErrorResponse({ status: 503 })));
    expect(root.querySelector('[data-testid="unanswered-rune-id"]')?.textContent?.trim()).toBe('840000:65');
    expect(root.querySelector('.skeleton-loader')).toBeNull();
  });

  // D-06, deliberate: String.replace with a string pattern adds a break
  // opportunity after the FIRST spacer only.
  it('FE-01: puts a zero-width space after the first • only', () => {
    const root = render(() => of({ rune: { entry: { symbol: 'X', spaced_rune: 'A•B•C' } } } as never));
    const text = root.querySelector('[data-testid="rune-id-text"]')?.textContent ?? '';
    expect(text).toContain('A•\u200BB•C');
    expect(text).not.toContain('B•\u200BC');
  });

  // An etcher picks any character as the symbol, a direction override included.
  it('keeps the symbol apart from the name, so it cannot change how the name reads', () => {
    const root = render(() => of({ rune: { entry: { symbol: '\u202E', spaced_rune: 'A•B' } } } as never));
    expect(root.querySelector('[data-testid="rune-id-text"] > bdi')?.textContent).toBe('\u202E');
    expect(root.querySelector('[data-testid="rune-id-text"]')?.textContent?.trim()).toBe('\u202E A•\u200BB');
  });
});
