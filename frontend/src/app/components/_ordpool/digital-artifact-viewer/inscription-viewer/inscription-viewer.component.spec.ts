import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';
import { InscriptionParserService, ParsedInscription } from 'ordpool-parser';

import { InscriptionViewerComponent } from './inscription-viewer.component';
import { ElectrsApiService } from '../../../../services/electrs-api.service';

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStubPipe implements PipeTransform { transform(v: string): string { return v; } }
@Pipe({ name: 'bytes', standalone: false })
class BytesStubPipe implements PipeTransform { transform(v: number): string { return `${v} B`; } }
@Pipe({ name: 'properties', standalone: false })
class PropertiesStubPipe implements PipeTransform { transform(v: unknown): unknown { return v; } }

const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');
const TARGET = '4c83f2e1d12d6f71e9f69159aff48f7946ce04c5ffcc3a3feee4080bac343722';

/**
 * A real envelope through the real parser: `OP_FALSE OP_IF "ord"`, content
 * type, then the given fields, then the body part, `OP_ENDIF`. Tag 11 is
 * ord's delegate (tag.rs); its value is the txid in internal byte order plus
 * the index, trimmed.
 */
function inscriptionWith(fields: string, bodyPart: string, contentType = 'text/plain'): ParsedInscription {
  const ct = hex(contentType);
  const script = '0063' + '03' + hex('ord') + '0101' + (ct.length / 2).toString(16).padStart(2, '0') + ct + fields + bodyPart + '68';
  const tx = { txid: 'ab'.repeat(32), vin: [{ witness: [script, 'c0' + '11'.repeat(32)] }], vout: [] } as never;
  return InscriptionParserService.parse(tx)[0];
}
const MALFORMED_DELEGATE = '010b' + '05' + '0102030405';
const VALID_DELEGATE = '010b' + '20' + Buffer.from(TARGET, 'hex').reverse().toString('hex');
const BODY = '00' + '02' + hex('hi');

function render(
  inscription: ParsedInscription,
  blockHeight = 900000,
  delegateTx: (txid: string) => Observable<unknown> = () => of({ vin: [], vout: [], status: { confirmed: true, block_height: blockHeight } }),
): HTMLElement {
  TestBed.configureTestingModule({
    declarations: [InscriptionViewerComponent, RelativeUrlStubPipe, BytesStubPipe, PropertiesStubPipe],
    providers: [{ provide: ElectrsApiService, useValue: {
      getTransaction$: delegateTx,
    } }],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(InscriptionViewerComponent);
  fixture.componentInstance.showDetails = true;
  fixture.componentInstance.parsedInscription = inscription;
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('InscriptionViewerComponent delegates, as ord (mapping B-03, FLD-08)', () => {
  it('FLD-08b: shows no delegate when the FIRST delegate field is malformed, even with a valid later one', () => {
    const inscription = inscriptionWith(MALFORMED_DELEGATE + VALID_DELEGATE, BODY);
    expect(inscription.getDelegates()).toEqual([`${TARGET}i0`]);
    const root = render(inscription);
    expect(root.textContent).not.toContain('Delegate Inscription');
  });

  it('a delegate whose transaction cannot be read says so instead of loading forever', () => {
    const root = render(inscriptionWith(VALID_DELEGATE, BODY), 900000, () => throwError(() => new HttpErrorResponse({ status: 404 })));
    expect(root.querySelector('[data-testid="delegate-unavailable"]')?.textContent?.trim()).toBe('The delegate inscription could not be loaded.');
    expect(root.querySelector('.skeleton-loader')).toBeNull();
  });

  it('a delegate whose transaction loads shows no failure note', () => {
    const root = render(inscriptionWith(VALID_DELEGATE, BODY));
    expect(root.querySelector('[data-testid="delegate-unavailable"]')).toBeNull();
  });

  it('shows only the first delegate when there are several', () => {
    const SECOND = '1f'.repeat(32);
    const second = '010b' + '20' + Buffer.from(SECOND, 'hex').reverse().toString('hex');
    const root = render(inscriptionWith(VALID_DELEGATE + second, BODY));
    expect(root.querySelectorAll('a[title]').length).toBe(1);
    expect(root.querySelector('a[title]')?.getAttribute('title')).toBe(`${TARGET}i0`);
  });
});

describe('InscriptionViewerComponent content size (mapping FLD-02)', () => {
  it('FLD-02b: says "No body" for an envelope without a body, where ord\'s content_length is null', () => {
    const root = render(inscriptionWith('', ''));
    expect(root.querySelector('[data-testid="inscription-content-size"]')?.textContent?.trim()).toBe('No body');
  });

  it('shows the size of a present body', () => {
    const root = render(inscriptionWith('', BODY));
    expect(root.querySelector('[data-testid="inscription-content-size"]')?.innerHTML).toContain('2 B');
  });
});

describe('InscriptionViewerComponent bitmap claims (mapping B-60, BMP-04)', () => {
  const body = (text: string): string => '00' + (text.length).toString(16).padStart(2, '0') + hex(text);

  it('BMP-04b: shows a claim as a claim, never as the valid bitmap', () => {
    const root = render(inscriptionWith('', body('840000.bitmap')), 900000);
    expect(root.querySelector('[data-testid="bitmap-claim"]')?.textContent?.replace(/\s+/g, ' ').trim())
      .toBe('Claims bitmap 840000. Whether it is the valid bitmap 840000 (the first non-cursed claim) is unknown: ordpool runs no bitmap index.');
    expect(root.querySelector('app-bitmap-viewer')).not.toBeNull();
  });

  it('shows no bitmap for a number above the block that inscribes it', () => {
    const root = render(inscriptionWith('', body('900001.bitmap')), 900000);
    expect(root.querySelector('app-bitmap-viewer')).toBeNull();
  });

  it('shows no bitmap for a .bitmap text that is not text/plain', () => {
    const root = render(inscriptionWith('', body('840000.bitmap'), 'text/html'), 900000);
    expect(root.querySelector('app-bitmap-viewer')).toBeNull();
  });
});
