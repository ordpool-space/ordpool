import { ChangeDetectorRef, SimpleChange } from '@angular/core';
import { InscriptionParserService, ParsedInscription } from 'ordpool-parser';

import { OrdDataComponent } from './ord-data.component';

const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');
const TARGET = '4c83f2e1d12d6f71e9f69159aff48f7946ce04c5ffcc3a3feee4080bac343722';
const reversedTarget = Buffer.from(TARGET, 'hex').reverse().toString('hex');

// A real envelope through the real parser (see inscription-viewer.component.spec.ts):
// content type text/plain, the given delegate fields (tag 11), body "hi".
function inscriptionWith(delegateFields: string): ParsedInscription {
  const script = '0063' + '03' + hex('ord') + '0101' + '0a' + hex('text/plain') + delegateFields + '00' + '02' + hex('hi') + '68';
  const tx = { txid: 'ab'.repeat(32), vin: [{ witness: [script, 'c0' + '11'.repeat(32)] }], vout: [] } as never;
  return InscriptionParserService.parse(tx)[0];
}

function delegateShown(inscription: ParsedInscription): string | undefined {
  const component = new OrdDataComponent({ markForCheck: () => undefined, detectChanges: () => undefined } as unknown as ChangeDetectorRef);
  component.inscriptions = [inscription];
  component.ngOnChanges({ inscriptions: new SimpleChange(undefined, component.inscriptions, true) });
  return component.inscriptionsData['text/plain'].delegate;
}

describe('OrdDataComponent delegate link, as ord (mapping B-03, FLD-08)', () => {
  it('links the first delegate field', () => {
    expect(delegateShown(inscriptionWith('010b20' + reversedTarget))).toBe(TARGET);
  });

  it('FLD-08c: links nothing when the first delegate field is malformed, even with a valid later one', () => {
    expect(delegateShown(inscriptionWith('010b05' + '0102030405' + '010b20' + reversedTarget))).toBeUndefined();
  });
});
