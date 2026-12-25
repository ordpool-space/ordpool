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
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';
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
    set: { imports: [...ORDPOOL_FORMAT_PIPES, CommonModule, RelativeUrlStubPipe, BytesStubPipe], schemas: [NO_ERRORS_SCHEMA] },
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

describe('the fee sums', () => {
  const busy = statsWith({ cat21Mint: 1, inscriptionMint: 1, runeMint: 1, brc20Mint: 1, src20Mint: 1 });
  busy.fees = { ...busy.fees, cat21Mints: 1000, inscriptionMints: 21_257, runeMints: 1430, nonUncommonRuneMints: 0, brc20Mints: 1_234_567, src20Mints: 1 };
  const now = Math.floor(Date.now() / 1000);
  const blockPrice = (EUR: number, USD: number, USDEUR: number): Price => ({ price: { EUR, USD }, exchangeRates: { USDEUR } } as unknown as Price);
  const shownIn = (root: HTMLElement): string[] => Array.from(root.querySelectorAll('[data-testid="ordpool-mint-fees"]')).map((e) => (e.textContent ?? '').replace(/\u00a0/g, ' '));
  const SATS = ['1 000 sats', '21 257 sats', '1 430 sats', '0 sats', '1 234 567 sats', '1 sats'];
  const AT_45K = ['€0.45', '€9.57', '€0.64', '€0.00', '€555.56', '<€0.01'];
  const AT_30K = ['€0.30', '€6.38', '€0.43', '€0.00', '€370.37', '<€0.01'];
  const AT_29K7 = ['€0.30', '€6.31', '€0.42', '€0.00', '€366.67', '<€0.01'];

  it.each<[string, Record<string, number> | null, Price | undefined, string[] | null]>([
    ['the live rate', { time: now, EUR: 45_000 }, undefined, AT_45K],
    ['no live rate', null, undefined, null],
    ['a live rate older than three hours', { time: now - 4 * 3600, EUR: 45_000 }, undefined, null],
    ["the block's price", null, blockPrice(30_000, 33_000, 0.9), AT_30K],
    ["the block's dollar price and an exchange rate", null, blockPrice(-1, 33_000, 0.9), AT_29K7],
    ["a block price of 0, before bitcoin had one", null, blockPrice(0, 0, 0.9), null],
    ['a block price without the currency or an exchange rate', null, blockPrice(-1, 33_000, 0), null],
  ])('are sats with the fiat half at %s', (_, conversions, price, fiat) => {
    expect(shownIn(render(busy, true, conversions, price).root)).toEqual(SATS.map((sats, i) => fiat ? `${sats} (${fiat[i]})` : sats));
  });

  it('shorten the id of the largest envelope and keep the whole one in the tooltip and the copy button', () => {
    const id = `${'9d9a40f84d6d9ef6'.repeat(4)}i0`;
    const stats = statsWith({ inscriptionMint: 1 });
    stats.inscriptions = { ...stats.inscriptions, largestEnvelopeInscriptionId: id };
    const { root } = render(stats);
    const shown = root.querySelector('[data-testid="largest-envelope-id"]') as HTMLElement;
    expect([shown.textContent, shown.title]).toEqual(['9d9a40f8…6d9ef6i0', id]);
    expect((root.querySelector('app-clipboard') as HTMLElement & { text: string }).text).toBe(id);
  });
});

describe('BlockOrdpoolStatsComponent values', () => {
  const SECTIONS = ['cat21', 'inscriptions', 'runes', 'brc20', 'src20'];

  it('groups every count, so no row shows four digits in a row', () => {
    const stats = getEmptyStats();
    for (const key of Object.keys(stats.amounts) as (keyof OrdpoolStats['amounts'])[]) { stats.amounts[key] = 12_345; }
    const { root } = render(stats);
    const cells = SECTIONS.flatMap((key) => Array.from(root.querySelectorAll(`#ordpool-stats-${key} td:last-child`), (td) => (td.textContent ?? '').trim()));
    expect(cells.filter((text) => /\d{4}/.test(text))).toEqual([]);
    expect(cells.filter((text) => text === '12\u00a0345')).toHaveLength(11);
  });

  it('an etching without a name says so and names its rune id', () => {
    const stats = statsWith({ runeEtch: 3 });
    // The first two as api.ordpool.space gives them for block 981332 (2026-12-23), the third without the id.
    stats.runes.runeEtchAttempts = [
      { txId: 'a1'.repeat(32), runeId: '981332:47', runeName: 'YANG', symbol: '\u{1f31e}' },
      { txId: 'b2'.repeat(32), runeId: '981332:1131', symbol: '\u{1f71a}' },
      { txId: 'c3'.repeat(32) },
    ] as OrdpoolStats['runes']['runeEtchAttempts'];
    const { root } = render(stats);
    const links = Array.from(root.querySelectorAll('[data-testid="ordpool-etching"]'));
    expect(links.map((a) => (a.textContent ?? '').replace(/\s+/g, ' ').trim())).toEqual(['\u{1f31e} YANG', '\u{1f71a} Unnamed (981332:1131)', 'Unnamed']);
    // the symbol stays apart from the name behind it
    expect(links.map((a) => a.querySelector('strong > bdi')?.textContent)).toEqual(['\u{1f31e}', '\u{1f71a}', '']);
  });
});

describe('BlockOrdpoolStatsComponent with a list the backend could not read completely', () => {
  const MISSING = 'Some entries are missing here because they could not be read. The numbers above include them.';
  const UNREADABLE = 'The entries could not be read. The numbers above include them.';
  const LISTS = [
    ['cat21MintActivity', 'cat21', 'All Mints'],
    ['runeEtchAttempts', 'runes', 'All Etchings'],
    ['runeMintActivity', 'runes', 'All Mints'],
    ['brc20DeployAttempts', 'brc20', 'All Deployments'],
    ['brc20MintActivity', 'brc20', 'All Mints'],
    ['src20DeployAttempts', 'src20', 'All Deployments'],
    ['src20MintActivity', 'src20', 'All Mints'],
  ] as const;
  const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const busy = (): OrdpoolStats => statsWith({ cat21Mint: 1, runeEtch: 1, runeMint: 1, brc20Deploy: 1, brc20Mint: 1, src20Deploy: 1, src20Mint: 1 });
  const notes = (root: HTMLElement): string[] => Array.from(root.querySelectorAll('[data-testid="ordpool-list-incomplete"]'), text);

  it.each(LISTS)('%s without any readable entry keeps its row and says so', (list, section, label) => {
    const { root } = render({ ...busy(), incompleteLists: [list] } as OrdpoolStats);
    const rows = Array.from(root.querySelectorAll(`#ordpool-stats-${section} tr`)).filter((tr) => text(tr.querySelector('td')) === label);
    expect(rows.map((tr) => text(tr.querySelector('td:last-child')))).toEqual([UNREADABLE]);
    expect(notes(root)).toEqual([UNREADABLE]);
  });

  it('a list with some readable entries shows them and says that others are missing', () => {
    const stats = busy();
    stats.brc20.brc20MintActivity = [['ordi', 3]];
    const { root } = render({ ...stats, incompleteLists: ['brc20MintActivity'] } as OrdpoolStats);
    expect(notes(root)).toEqual([MISSING]);
    expect(Array.from(root.querySelectorAll('#ordpool-stats-brc20 .table-cell'), text)).toEqual(['3 x', 'ordi']);
  });

  it('complete lists carry no such sentence, and an empty one has no row', () => {
    const { root } = render(busy());
    expect(notes(root)).toEqual([]);
    expect(text(root)).not.toContain('All Mints');
  });
});
