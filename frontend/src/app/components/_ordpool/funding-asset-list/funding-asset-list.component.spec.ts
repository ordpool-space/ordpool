import { CommonModule } from '@angular/common';
import { Pipe, PipeTransform, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterModule } from '@angular/router';
import { UtxoAssetDetail } from 'ordpool-sdk';

import { RuneEtchingResolverService } from '../rune-etching-resolver.service';
import { FundingAssetListComponent, cat21CatUrl, cat21SatUrl, numberedCats } from './funding-asset-list.component';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';

/** mempool's router-prefix pipe; identity here, the list only reads the link target. */
@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStubPipe implements PipeTransform {
  transform(url: string): string { return url; }
}

const INSCRIPTION = 'a'.repeat(64) + 'i0';
const CAT = 'c'.repeat(64) + 'i0';
const OTHER_CAT = 'd'.repeat(64) + 'i0';
/** The sat both cats sit on; any sat number, the list only builds the link from it. */
const CAT_SAT = 1971987;
const ETCHED = 'DOG•GO•TO•THE•MOON';
const ETCHING_TXID = 'e'.repeat(64);
/** A reserved rune: its etching is all zeros, so the resolver records null and it is never linked. */
const RESERVED = 'UNCOMMON•GOODS';
/** A rune the resolver has no answer for yet. */
const UNRESOLVED = 'NOT•ASKED•YET';

describe('FundingAssetListComponent', () => {
  let fixture: ComponentFixture<FundingAssetListComponent>;

  function render(assets: UtxoAssetDetail): HTMLElement {
    fixture.componentRef.setInput('assets', assets);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const item = (root: HTMLElement, id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
  const links = (el: HTMLElement | null): { text: string; href: string | null; target: string | null; rel: string | null }[] =>
    Array.from(el?.querySelectorAll('a') ?? []).map((a) => ({
      text: (a.textContent ?? '').trim(), href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'),
    }));

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [FundingAssetListComponent, RelativeUrlStubPipe, ShortenStringPipe],
      imports: [CommonModule, RouterModule.forRoot([])],
      providers: [{
        provide: RuneEtchingResolverService,
        useValue: { resolved: signal<ReadonlyMap<string, string | null>>(new Map([[ETCHED, ETCHING_TXID], [RESERVED, null]])) },
      }],
    });
    fixture = TestBed.createComponent(FundingAssetListComponent);
  });

  it('links an inscription to the transaction that created it', () => {
    const root = render({ inscriptionIds: [INSCRIPTION], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null });
    expect(links(item(root, 'funding-asset-inscriptions'))).toEqual([
      { text: `${INSCRIPTION.slice(0, 8)}...${INSCRIPTION.slice(-8)}`, href: '/tx/' + 'a'.repeat(64), target: '_blank', rel: 'noopener' },
    ]);
    // Shortened in the middle, the full id one hover away (FAMILY_UX).
    expect(item(root, 'funding-asset-inscriptions')?.querySelector('a')?.getAttribute('title')).toBe(INSCRIPTION);
  });

  it('links a rune to its etching once resolved, and leaves a reserved or unresolved rune as plain text', () => {
    const root = render({ inscriptionIds: [], runeBalances: null, runeNames: [ETCHED, RESERVED, UNRESOLVED], catIds: [], cats: [], catSat: null, rareSat: null });
    const runes = item(root, 'funding-asset-runes');
    expect(links(runes)).toEqual([{ text: ETCHED, href: '/tx/' + ETCHING_TXID, target: '_blank', rel: 'noopener' }]);
    expect((runes?.textContent ?? '').replace(/\s+/g, ' ')).toContain(`${ETCHED}, ${RESERVED}, ${UNRESOLVED}`);
  });

  it('without cat numbers (a port that does not look them up) names the count and links the cats\' sat page', () => {
    const root = render({ inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [CAT], cats: [], catSat: CAT_SAT, rareSat: null });
    const cats = item(root, 'funding-asset-cats');
    expect(links(cats)).toEqual([
      { text: 'view on cat21.space', href: `https://cat21.space/sat/${CAT_SAT}`, target: '_blank', rel: 'noopener' },
    ]);
    expect((cats?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('CAT-21 cat: 1, view on cat21.space');
  });

  it('without cat numbers and without a reported sat names the count alone, linking nothing', () => {
    // undefined stays in: a port's JSON can omit the field even though the type requires it.
    for (const catSat of [null, undefined]) {
      const root = render({ inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [CAT, OTHER_CAT], cats: [], catSat: catSat as number | null, rareSat: null });
      const cats = item(root, 'funding-asset-cats');
      expect(links(cats)).toEqual([]);
      expect((cats?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('CAT-21 cats: 2');
    }
  });

  it('links sat 0 like any other sat: the sat is compared with null, not tested for truthiness', () => {
    const root = render({ inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [CAT], cats: [], catSat: 0, rareSat: null });
    expect(links(item(root, 'funding-asset-cats')).map((l) => l.href)).toEqual(['https://cat21.space/sat/0']);
  });

  it('names a numbered cat "Cat #N", linked to its cat21.space page, the Genesis cat #0 included', () => {
    const root = render({
      inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [CAT, OTHER_CAT], catSat: null, rareSat: null,
      cats: [{ id: CAT, number: 0 }, { id: OTHER_CAT, number: 1234 }],
    });
    expect(links(item(root, 'funding-asset-cats'))).toEqual([
      { text: 'Cat #0', href: 'https://cat21.space/cat/0', target: '_blank', rel: 'noopener' },
      { text: 'Cat #1234', href: 'https://cat21.space/cat/1234', target: '_blank', rel: 'noopener' },
    ]);
  });

  it('one cat whose number lookup failed turns the whole entry into the count and the sat page, as the picker row does', () => {
    const root = render({
      inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [CAT, OTHER_CAT], catSat: CAT_SAT, rareSat: null,
      cats: [{ id: CAT, number: null }, { id: OTHER_CAT, number: 1234 }],
    });
    const cats = item(root, 'funding-asset-cats');
    expect(links(cats)).toEqual([
      { text: 'view on cat21.space', href: `https://cat21.space/sat/${CAT_SAT}`, target: '_blank', rel: 'noopener' },
    ]);
    expect((cats?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('CAT-21 cats: 2, view on cat21.space');
  });

  it('names a rare sat by its sat number, linked to its cat21.space sat page, with rarity and block', () => {
    const root = render({ inscriptionIds: [], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: { sat: '1050000000000000', block: 210000, rarity: 'uncommon' } });
    const rare = item(root, 'funding-asset-rare-sat');
    expect(links(rare)).toEqual([
      { text: 'sat\u00A01050000000000000', href: 'https://cat21.space/sat/1050000000000000', target: '_blank', rel: 'noopener' },
    ]);
    expect((rare?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('Rare sat: uncommon, sat 1050000000000000, block 210000');
  });

  it('renders only the kinds the coin carries', () => {
    const root = render({ inscriptionIds: [INSCRIPTION], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null });
    expect(item(root, 'funding-asset-runes')).toBeNull();
    expect(item(root, 'funding-asset-cats')).toBeNull();
    expect(item(root, 'funding-asset-rare-sat')).toBeNull();
  });

  it('cat21SatUrl is the cat21.space sat page, cat21CatUrl its cat page', () => {
    expect(cat21SatUrl(1971987)).toBe('https://cat21.space/sat/1971987');
    expect(cat21CatUrl(0)).toBe('https://cat21.space/cat/0');
  });

  describe('numberedCats (what a picker row lists by number)', () => {
    it('lists every cat when every number is known, cat #0 included', () => {
      expect(numberedCats({ catIds: [CAT, OTHER_CAT], cats: [{ id: CAT, number: 0 }, { id: OTHER_CAT, number: 7 }] }))
        .toEqual([{ id: CAT, number: 0 }, { id: OTHER_CAT, number: 7 }]);
    });

    it('is null when any number is unknown, so the row keeps the count and the sat page', () => {
      expect(numberedCats({ catIds: [CAT, OTHER_CAT], cats: [{ id: CAT, number: 0 }, { id: OTHER_CAT, number: null }] })).toBeNull();
    });

    it('is null without cat numbers at all, and for a coin with no cats', () => {
      expect(numberedCats({ catIds: [CAT] })).toBeNull();
      expect(numberedCats({ catIds: [] })).toBeNull();
    });
  });
});
