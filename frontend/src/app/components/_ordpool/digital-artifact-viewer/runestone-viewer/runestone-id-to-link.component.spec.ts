import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';

jest.mock('ordpool-sdk', () => ({ parseOrdJson: jest.requireActual('ordpool-sdk/rune').parseOrdJson }));

import { RunestoneIdToLinkComponent } from './runestone-id-to-link.component';
import { OrdApiService, RuneLookup } from '../../../../services/ordinals/ord-api.service';

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStubPipe implements PipeTransform { transform(v: string): string { return v; } }

function render(lookup: () => Observable<RuneLookup>): HTMLElement {
  TestBed.configureTestingModule({
    declarations: [RunestoneIdToLinkComponent, RelativeUrlStubPipe],
    providers: [{ provide: OrdApiService, useValue: { getRuneLookup: lookup } }],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(RunestoneIdToLinkComponent);
  fixture.componentInstance.runeId = { block: 840000, tx: 65 };
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('RunestoneIdToLinkComponent (mapping B-09)', () => {
  it('shows the bare id, not an endless loader, when ord does not answer', () => {
    const root = render(() => throwError(() => new HttpErrorResponse({ status: 503 })));
    expect(root.querySelector('[data-testid="unanswered-rune-id"]')?.textContent?.trim()).toBe('840000:65');
    expect(root.querySelector('.skeleton-loader')).toBeNull();
  });

  it('says "no such rune" for ord\'s 404 answer', () => {
    const root = render(() => of({ rune: null }));
    expect(root.querySelector('[data-testid="unknown-rune-id"]')?.textContent?.trim()).toBe('840000:65 (no such rune)');
  });

  // An etcher picks any character as the symbol, a direction override included.
  it('keeps the symbol apart from the name, so it cannot change how the name reads', () => {
    const root = render(() => of({ rune: { entry: { symbol: '\u202E', spaced_rune: 'A•B', etching: 'ab' } } } as never));
    expect(root.querySelector('strong > bdi')?.textContent).toBe('\u202E');
    expect(root.querySelector('strong')?.textContent).toBe('\u202E A•B');
  });
});
