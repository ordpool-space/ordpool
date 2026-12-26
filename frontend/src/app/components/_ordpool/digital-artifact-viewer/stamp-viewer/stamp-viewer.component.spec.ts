import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ParsedStamp } from 'ordpool-parser';

import { StampViewerComponent } from './stamp-viewer.component';
import { ORDPOOL_FORMAT_PIPES } from '../../formats.pipe';

// The fields the viewer reads, in the shape ordpool-parser d8caafa returns
// (src/types/parsed-stamp.ts: fileSuffix, cpid, classification).
function stamp(fields: { classification: ParsedStamp['classification']; cpid: string | null }): ParsedStamp {
  return {
    uniqueId: `stamp-${fields.cpid}`, contentType: 'image/png', fileSuffix: 'png', ...fields,
    getDataRaw: () => new Uint8Array([1, 2, 3]), getDataUri: () => 'data:image/png;base64,AQID', getContent: () => '',
  } as unknown as ParsedStamp;
}

function render(p: ParsedStamp): HTMLElement {
  TestBed.configureTestingModule({ imports: [...ORDPOOL_FORMAT_PIPES], declarations: [StampViewerComponent], schemas: [NO_ERRORS_SCHEMA] });
  const fixture = TestBed.createComponent(StampViewerComponent);
  fixture.componentInstance.showDetails = true;
  fixture.componentInstance.parsedStamp = p;
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const cell = (root: HTMLElement, id: string): string | undefined => root.querySelector(`[data-testid="${id}"]`)?.textContent?.trim();

describe('StampViewerComponent classification (mapping B-50)', () => {
  it('STAMP-19: shows stampchain\'s classification, asset and suffix', () => {
    const root = render(stamp({ classification: 'stamp', cpid: 'A12345678901234567' }));
    expect([cell(root, 'stamp-classification'), cell(root, 'stamp-cpid'), cell(root, 'stamp-file-suffix')])
      .toEqual(['stamp', 'A12345678901234567', 'png']);
  });

  it('says unknown when the parser cannot decide it, and names an invalid asset id', () => {
    const root = render(stamp({ classification: null, cpid: null }));
    expect([cell(root, 'stamp-classification'), cell(root, 'stamp-cpid')]).toEqual(['unknown', 'invalid asset id']);
  });
});
