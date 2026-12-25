import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { OrdpoolCountPipe } from '../../formats.pipe';
import { ListPagerComponent } from '../list-pager/list-pager.component';
import { MetadataViewerComponent } from './metadata-viewer.component';

function render(data: unknown): { fixture: ComponentFixture<MetadataViewerComponent>; root: HTMLElement } {
  TestBed.configureTestingModule({ declarations: [MetadataViewerComponent], imports: [OrdpoolCountPipe, ListPagerComponent], schemas: [NO_ERRORS_SCHEMA] });
  const fixture = TestBed.createComponent(MetadataViewerComponent);
  fixture.componentRef.setInput('data', data);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}
const text = (e: Element | null | undefined): string => e?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const keys = (root: HTMLElement): string[] => Array.from(root.querySelectorAll('.key .hljs-attr')).map(text);
const many = <T>(n: number, of: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => of(i));
const pagers = (root: HTMLElement): number => root.querySelectorAll('app-list-pager').length;

describe('MetadataViewerComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows the usual metadata of a collection completely: nested map, list of maps, plain list', () => {
    const { root } = render({ name: 'Cat', edition: 7, rare: false, attributes: [{ trait_type: 'Fur', value: 'Black' }, { trait_type: 'Eyes', value: 'Green' }], links: { site: 'example' }, tags: ['a', 'b'] });
    expect(keys(root)).toEqual(['name', 'edition', 'rare', 'attributes', 'trait_type', 'value', 'trait_type', 'value', 'links', 'site', 'tags']);
    for (const shown of ['Cat', '7', 'false', 'Black', 'Green', 'example', 'a', 'b']) { expect(text(root)).toContain(shown); }
    expect(root.querySelector('button')).toBeNull();
    expect(pagers(root)).toBe(0);
  });

  it('a large map shows 20 entries, the last page the last ones', async () => {
    const { fixture, root } = render(Object.fromEntries(many(5000, (i) => [`k${i}`, i])));
    expect(keys(root)).toEqual(many(20, (i) => `k${i}`));
    expect(pagers(root)).toBe(1);
    Array.from(root.querySelectorAll<HTMLElement>('app-list-pager a.page-link')).find((a) => a.textContent?.trim().startsWith('250'))?.click();
    await fixture.whenStable(); // the page buttons report a click asynchronously
    fixture.detectChanges();
    expect(keys(root)).toEqual(many(20, (i) => `k${4980 + i}`));
  });

  it('other metadata starts at the first page', () => {
    const { fixture, root } = render(Object.fromEntries(many(100, (i) => [`k${i}`, i])));
    fixture.componentInstance.goTo(3);
    fixture.componentRef.setInput('data', Object.fromEntries(many(100, (i) => [`n${i}`, i])));
    fixture.detectChanges();
    expect(keys(root)[0]).toBe('n0');
  });

  it('a large list shows 20 items', () => {
    const { root } = render({ list: many(5000, (i) => `item ${i}`) });
    expect(root.querySelectorAll('.list-unstyled li').length).toBe(20);
    expect(pagers(root)).toBe(1);
  });

  it('a list of 20 needs no pages', () => {
    const { root } = render({ list: many(20, (i) => `item ${i}`) });
    expect(root.querySelectorAll('.list-unstyled li').length).toBe(20);
    expect(pagers(root)).toBe(0);
  });

  it('a byte string is one value in hex, with its length when shortened', () => {
    expect(text(render({ hash: new Uint8Array([0, 255, 16]) }).root)).toBe('hash:00ff10');
    TestBed.resetTestingModule();
    const { root } = render({ blob: new Uint8Array(100000).fill(171) });
    expect(keys(root)).toEqual(['blob']);
    expect(text(root)).toBe(`blob:${'ab'.repeat(32)}... (100000 bytes)`);
  });

  it('metadata that is a single value is shown as this value', () => {
    expect(text(render('just a sentence').root)).toBe('just a sentence');
    TestBed.resetTestingModule();
    expect(text(render(new Uint8Array([1, 2])).root)).toBe('0102');
  });

  it('metadata with more nested rows than fit is opened level by level', () => {
    const { fixture, root } = render(Object.fromEntries(many(20, (a) => [`a${a}`, Object.fromEntries(many(20, (b) => [`b${b}`, many(20, (c) => c)]))])));
    expect(keys(root)).toEqual(many(20, (a) => `a${a}`));
    const buttons = Array.from(root.querySelectorAll('button'));
    expect(buttons.map(text)).toEqual(many(20, () => 'Show 20 entries'));
    buttons[3].click();
    fixture.detectChanges();
    expect(keys(root).filter((k) => k.startsWith('b'))).toEqual(many(20, (b) => `b${b}`));
  });

  it('names a single entry in the singular', () => {
    const deep = many(100, (i) => i).reduce<unknown>((inner) => ({ x: inner }), 'end');
    const { root } = render(deep);
    expect(keys(root)).toEqual(['x']);
    expect(text(root.querySelector('button'))).toBe('Show 1 entry');
  });

  it('very deep nesting renders without an error', () => {
    const deep = many(20000, (i) => i).reduce<unknown>((inner) => [inner], 'end');
    expect(render({ deep }).root.querySelectorAll('button').length).toBe(1);
  });
});
