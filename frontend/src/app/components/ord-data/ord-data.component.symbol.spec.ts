import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RunestoneSpec } from 'ordpool-parser';

import { OrdDataComponent } from './ord-data.component';

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStubPipe implements PipeTransform { transform(v: string): string { return v; } }
@Pipe({ name: 'amountShortener', standalone: false })
class AmountStubPipe implements PipeTransform { transform(v: unknown): string { return String(v); } }
@Pipe({ name: 'bytes', standalone: false })
class BytesStubPipe implements PipeTransform { transform(v: unknown): string { return String(v); } }

function render(runestone: object): HTMLElement {
  TestBed.configureTestingModule({
    declarations: [OrdDataComponent, RelativeUrlStubPipe, AmountStubPipe, BytesStubPipe],
    imports: [CommonModule],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(OrdDataComponent);
  fixture.componentRef.setInput('runeInfo', { '840000:1': { txid: 'ab', etching: { symbol: '\u202E', runeName: 'A•B', divisibility: 0, terms: { amount: 5n } } } });
  fixture.componentRef.setInput('type', 'vout');
  fixture.componentRef.setInput('runestone', runestone as RunestoneSpec);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}
const line = (root: HTMLElement): string => (root.textContent ?? '').replace(/\s+/g, ' ').trim();
const etching = { symbol: '\u202E', runeName: 'A•B', divisibility: 0, terms: { amount: 1n, cap: 2n } };

// An etcher picks any character as the symbol, a direction override included.
describe('OrdDataComponent keeps a rune symbol apart from the name behind it', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('in a mint', () => {
    const root = render({ mint: { block: 840000n, tx: 1 } });
    expect(root.querySelector('bdi')?.textContent).toBe('\u202E');
    expect(line(root)).toBe('Mint 5 \u202EA•B');
  });

  it('in an etching with a premine', () => {
    expect(line(render({ etching: { ...etching, premine: 2n } }))).toContain('\u2068\u202E\u2069 A•B');
  });

  it('in an etching without one', () => {
    expect(line(render({ etching }))).toBe('Etching of \u2068\u202E\u2069 A•B');
  });
});
