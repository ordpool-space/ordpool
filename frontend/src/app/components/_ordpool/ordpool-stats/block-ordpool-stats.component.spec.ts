import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { getEmptyStats, OrdpoolStats } from 'ordpool-parser';
import { of } from 'rxjs';

// The SharedModule import graph reaches files Jest cannot resolve; the test
// replaces the component's imports anyway (overrideComponent below).
jest.mock('../../../shared/shared.module', () => ({ SharedModule: class {} }));
jest.mock('../digital-artifact-viewer/inscription-viewer/mini-inscription-viewer.component', () => ({ MiniInscriptionViewerComponent: class {} }));

import { IndexerProgressService } from '../../../services/ordinals/indexer-progress.service';
import { Price } from '../../../services/price.service';
import { StateService } from '../../../services/state.service';
import { BlockOrdpoolStatsComponent, sectionActivity } from './block-ordpool-stats.component';

@Pipe({ name: 'relativeUrl', standalone: true })
class RelativeUrlStubPipe implements PipeTransform { transform(v: string): string { return v; } }
@Pipe({ name: 'bytes', standalone: true })
class BytesStubPipe implements PipeTransform { transform(v: number): string { return `${v} B`; } }

/** Empty stats from the parser itself, with the given counts set. */
function statsWith(amounts: Partial<OrdpoolStats['amounts']>): OrdpoolStats {
  const stats = getEmptyStats();
  stats.amounts = { ...stats.amounts, ...amounts };
  return stats;
}

function render(stats: OrdpoolStats, showSkeleton = true, conversions: Record<string, number> | null = null, blockConversion?: Price) {
  TestBed.configureTestingModule({
    providers: [{ provide: IndexerProgressService, useValue: { progress$: of(null) } }, { provide: StateService, useValue: { conversions$: of(conversions), fiatCurrency$: of('EUR'), network: '' } }],
  });
  TestBed.overrideComponent(BlockOrdpoolStatsComponent, {
    set: { imports: [CommonModule, RelativeUrlStubPipe, BytesStubPipe], schemas: [NO_ERRORS_SCHEMA] },
  });
  const fixture = TestBed.createComponent(BlockOrdpoolStatsComponent);
  fixture.componentRef.setInput('ordpoolStats', stats);
  fixture.componentRef.setInput('blockId', 'a'.repeat(64));
  fixture.componentRef.setInput('showSkeleton', showSkeleton);
  fixture.componentRef.setInput('blockConversion', blockConversion);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const toggle = (key: string) => root.querySelector(`[data-testid="ordpool-section-toggle-${key}"]`) as HTMLButtonElement;
  const rows = (key: string) => root.querySelector(`#ordpool-stats-${key}`)!.querySelectorAll('tr:not(.bg-box)').length; // why: every section renders its tbody
  return { fixture, root, toggle, rows };
}

describe('sectionActivity', () => {
  it('counts the actions each section lists', () => {
    const a = statsWith({ cat21Mint: 2, inscriptionMint: 3, runeEtch: 1, runeMint: 4, runeCenotaph: 5, brc20Deploy: 1, brc20Mint: 1, brc20Transfer: 1, src20Deploy: 2, src20Mint: 0, src20Transfer: 7 }).amounts;
    expect(sectionActivity('cat21', a)).toBe(2);
    expect(sectionActivity('inscriptions', a)).toBe(3);
    expect(sectionActivity('runes', a)).toBe(10);
    expect(sectionActivity('brc20', a)).toBe(3);
    expect(sectionActivity('src20', a)).toBe(9);
  });
});

describe('BlockOrdpoolStatsComponent folding', () => {
  it('folds the sections with nothing in them and keeps the busy ones open', () => {
    const { toggle, rows } = render(statsWith({ inscriptionMint: 12, runeMint: 5 }));
    for (const key of ['cat21', 'brc20', 'src20']) {
      expect(toggle(key).getAttribute('aria-expanded')).toBe('false');
      expect(rows(key)).toBe(0);
    }
    for (const key of ['inscriptions', 'runes']) {
      expect(toggle(key).getAttribute('aria-expanded')).toBe('true');
      expect(rows(key)).toBeGreaterThan(0);
    }
  });

  it('opens a folded section on click and folds it again', () => {
    const { fixture, toggle, rows } = render(statsWith({}));
    toggle('brc20').click();
    fixture.detectChanges();
    expect(toggle('brc20').getAttribute('aria-expanded')).toBe('true');
    expect(rows('brc20')).toBeGreaterThan(0);
    toggle('brc20').click();
    fixture.detectChanges();
    expect(toggle('brc20').getAttribute('aria-expanded')).toBe('false');
    expect(rows('brc20')).toBe(0);
  });

  it('gives only an open section the spacer row below it', () => {
    const { fixture, root, toggle } = render(statsWith({ runeMint: 5 }));
    const spacers = (key: string) => root.querySelector(`#ordpool-stats-${key}`)!.querySelectorAll('tr.bg-box').length; // why: every section renders its tbody
    expect(spacers('runes')).toBe(1);
    expect(spacers('cat21')).toBe(0);
    toggle('cat21').click();
    fixture.detectChanges();
    expect(spacers('cat21')).toBe(1);
  });

  it('keeps every section open while the rows are still loading', () => {
    const { toggle } = render(statsWith({}), false);
    for (const key of ['cat21', 'inscriptions', 'runes', 'brc20', 'src20']) {
      expect(toggle(key).getAttribute('aria-expanded')).toBe('true');
    }
  });

  it('starts the next block from its own activity, not from the last block\'s clicks', () => {
    const { fixture, toggle } = render(statsWith({}));
    toggle('cat21').click();
    fixture.detectChanges();
    expect(toggle('cat21').getAttribute('aria-expanded')).toBe('true');
    fixture.componentRef.setInput('blockId', 'b'.repeat(64));
    fixture.componentRef.setInput('ordpoolStats', statsWith({}));
    fixture.detectChanges();
    expect(toggle('cat21').getAttribute('aria-expanded')).toBe('false');
  });
});

describe('the fiat half of the fee sums', () => {
  const busy = statsWith({ cat21Mint: 1, inscriptionMint: 1, runeMint: 1, brc20Mint: 1, src20Mint: 1 });
  const now = Math.floor(Date.now() / 1000);
  const blockPrice = (EUR: number, USD: number, USDEUR: number): Price => ({ price: { EUR, USD }, exchangeRates: { USDEUR } } as unknown as Price);
  const amounts = (root: HTMLElement): number[] => [root.querySelectorAll('app-amount').length, root.querySelectorAll('app-fiat').length];

  it.each<[string, Record<string, number> | null, Price | undefined, number]>([
    ['the live rate', { time: now, EUR: 45_000 }, undefined, 6],
    ['no live rate', null, undefined, 0],
    ['a live rate older than three hours', { time: now - 4 * 3600, EUR: 45_000 }, undefined, 0],
    ["the block's price", null, blockPrice(30_000, 33_000, 0.9), 6],
    ["the block's dollar price and an exchange rate", null, blockPrice(-1, 33_000, 0.9), 6],
    ["a block price of 0, before bitcoin had one", null, blockPrice(0, 0, 0.9), 0],
    ['a block price without the currency or an exchange rate', null, blockPrice(-1, 33_000, 0), 0],
  ])('with %s', (_, conversions, price, shown) => {
    expect(amounts(render(busy, true, conversions, price).root)).toEqual([6, shown]);
  });
});
