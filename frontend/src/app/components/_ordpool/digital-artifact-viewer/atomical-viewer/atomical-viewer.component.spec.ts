import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ParsedAtomical } from 'ordpool-parser';

import { OrdpoolCountPipe } from '../../formats.pipe';
import { ListPagerComponent } from '../list-pager/list-pager.component';
import { AtomicalViewerComponent } from './atomical-viewer.component';

const file = (i: number, contentType = 'text/plain') => ({ name: `file ${i}`, contentType, data: new Uint8Array(3), getDataUri: () => `data:${contentType};base64,AAAA` });

function render(args: Record<string, unknown> | undefined, files: unknown[] = []): { fixture: ComponentFixture<AtomicalViewerComponent>; root: HTMLElement } {
  TestBed.configureTestingModule({ imports: [AtomicalViewerComponent] });
  TestBed.overrideComponent(AtomicalViewerComponent, { set: { imports: [OrdpoolCountPipe, ListPagerComponent], schemas: [NO_ERRORS_SCHEMA] } });
  const fixture = TestBed.createComponent(AtomicalViewerComponent);
  fixture.componentInstance.showDetails = true;
  fixture.componentInstance.parsedAtomical = {
    uniqueId: 'x', transactionId: 'ab'.repeat(32), operation: 'nft',
    getArgs: () => args, getFiles: () => files, getPayloadRaw: () => new Uint8Array(5),
  } as unknown as ParsedAtomical;
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}
const cells = (root: HTMLElement): string[][] => Array.from(root.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? ''));

describe('AtomicalViewerComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('prints a map whose keys are named like methods, and the files after it', () => {
    const { root } = render({ meta: { toString: 1, big: 9007199254740993n } }, [file(1)]);
    expect(cells(root)).toEqual([
      ['meta', '{"toString":1,"big":"9007199254740993"}'],
      ['file 1', 'text/plain', '3 bytes'],
      ['CBOR payload size', '5 bytes'],
    ]);
  });

  it('many arguments show one page of rows, the next page the next ones', async () => {
    const { fixture, root } = render(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i])));
    expect(cells(root).slice(0, -1)).toEqual(Array.from({ length: 20 }, (_, i) => [`k${i}`, `${i}`]));
    Array.from(root.querySelectorAll<HTMLElement>('a.page-link')).find((a) => a.textContent?.trim() === '2')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(cells(root).slice(0, -1)).toEqual(Array.from({ length: 20 }, (_, i) => [`k${20 + i}`, `${20 + i}`]));
  });

  it('many files show one page of rows and of pictures', () => {
    const { root } = render(undefined, Array.from({ length: 300 }, (_, i) => file(i, 'image/png')));
    expect(cells(root).length).toBe(21);
    expect(root.querySelectorAll('img').length).toBe(20);
    expect(root.querySelectorAll('ngb-pagination').length).toBe(1);
  });
});
