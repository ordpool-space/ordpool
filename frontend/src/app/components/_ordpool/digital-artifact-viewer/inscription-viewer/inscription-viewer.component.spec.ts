import { ChangeDetectorRef, NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { HttpErrorResponse } from '@angular/common/http';
import { defer, NEVER, Observable, of, throwError } from 'rxjs';
import { InscriptionParserService, ParsedInscription } from 'ordpool-parser';

import { InscriptionViewerComponent } from './inscription-viewer.component';
import { ListPagerComponent } from '../list-pager/list-pager.component';
import { OrdpoolCountPipe } from '../../formats.pipe';
import { ElectrsApiService } from '../../../../services/electrs-api.service';
import { OrdApiService } from '../../../../services/ordinals/ord-api.service';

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

/** What our ord answers: the inscription's number (`null`: 404), `'down'`, the height it has indexed, and the parents it lists. */
interface OrdWorld { number?: number | null | 'down'; indexedHeight?: number; parents?: string[] | 'down' | 'loading' }

let lastFixture: ComponentFixture<InscriptionViewerComponent>;

function render(
  inscription: ParsedInscription,
  blockHeight = 900000,
  delegateTx: (txid: string) => Observable<unknown> = () => of({ vin: [], vout: [], status: { confirmed: true, block_height: blockHeight } }),
  ord: OrdWorld = {},
): HTMLElement {
  TestBed.configureTestingModule({
    declarations: [InscriptionViewerComponent, RelativeUrlStubPipe, BytesStubPipe, PropertiesStubPipe],
    imports: [ListPagerComponent, OrdpoolCountPipe],
    providers: [{ provide: ElectrsApiService, useValue: {
      getTransaction$: delegateTx,
    } }, { provide: OrdApiService, useValue: {
      getInscriptionNumber: () => (ord.number === 'down' ? throwError(() => new HttpErrorResponse({ status: 503 })) : of(ord.number === undefined ? 7 : ord.number)),
      getIndexedHeight: () => of(ord.indexedHeight ?? 979348),
      getListedParents: (_id: string, claimed: string[]) => ord.parents === 'loading' ? NEVER
        : ord.parents === 'down' ? throwError(() => new HttpErrorResponse({ status: 503 })) : of(claimed.filter((c) => (ord.parents ?? []).includes(c))),
    } }],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = lastFixture = TestBed.createComponent(InscriptionViewerComponent);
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

  // The way ord and our backend resolve a delegate: one step, then the target's own body.
  it.each([
    ['delegates to itself', TARGET],
    ['delegates again', '1f'.repeat(32)],
  ])('a delegate that %s shows its own content', (_, next) => {
    const ct = hex('text/plain');
    const field = '010b' + '20' + Buffer.from(next, 'hex').reverse().toString('hex');
    const script = '0063' + '03' + hex('ord') + '0101' + (ct.length / 2).toString(16).padStart(2, '0') + ct + field + BODY + '68';
    const asked: string[] = [];
    const root = render(inscriptionWith(VALID_DELEGATE, ''), 900000, (txid) => defer(() => {
      asked.push(txid); // counted when it is subscribed to, which is when the request goes out
      return of({ txid, vin: [{ witness: [script, 'c0' + '11'.repeat(32)] }], vout: [], status: { confirmed: true, block_height: 800000 } });
    }));
    expect(root.querySelectorAll('app-inscription-viewer').length).toBe(1);
    expect(root.querySelectorAll('a[title]').length).toBe(1);
    const shown = lastFixture.debugElement.query(By.css('app-inscription-viewer')).componentInstance as InscriptionViewerComponent;
    expect(shown._parsedInscription?.inscriptionId).toBe(`${TARGET}i0`);
    expect(shown._parsedInscription?.contentSize).toBe(2);
    expect(asked.filter((txid) => txid === TARGET)).toEqual([TARGET]);
    expect(asked).not.toContain('1f'.repeat(32));
  });
});

// ord's inscription page: every detail is the inscription's own, only /preview and /content follow the delegate.
describe('InscriptionViewerComponent: an inscription\'s own details beside the content of its delegate', () => {
  afterEach(() => TestBed.resetTestingModule());

  const push = (h: string): string => (h.length / 2).toString(16).padStart(2, '0') + h;
  const cborText = (t: string): string => (0x60 + t.length).toString(16) + hex(t);
  const idOf = (n: string): string => n.repeat(32) + 'i0';
  const parent = (n: string): string => '0103' + push(n.repeat(32));
  /** Every field the page shows a detail of: parent, metadata, title, trait, gallery, metaprotocol, note, rune, pointer, encoding. */
  const details = (who: string, n: string): string => parent(n)
    + '0105' + push('a1' + cborText('Artist') + cborText(`${who} meta`))
    + '0111' + push('a2' + '0081' + 'a1' + '0058' + '20' + n.repeat(32) + '01a2' + '00' + cborText(`${who} title`) + '01a1' + cborText(`${who} trait`) + cborText('v'))
    + '0107' + push(hex(`${who} protocol`))
    + '010f' + push(hex(`${who} note`))
    + '010d' + push(n)
    + '0102' + push(n);
  const target = (fields: string, body = BODY, contentType = 'text/html') => {
    const parsed = '0063' + '03' + hex('ord') + '0101' + push(hex(contentType)) + fields + body + '68';
    return (txid: string) => of(txid === TARGET
      ? { txid, vin: [{ witness: [parsed, 'c0' + '11'.repeat(32)] }], vout: [], status: { confirmed: true, block_height: 800000 } }
      : { vin: [], vout: [], status: { confirmed: true, block_height: 900000 } });
  };
  const settled = async (root: HTMLElement): Promise<HTMLElement> => {
    for (let i = 0; i < 3; i++) {
      await new Promise((done) => setTimeout(done));
      lastFixture.debugElement.queryAll(By.directive(InscriptionViewerComponent)).forEach((e) => e.injector.get(ChangeDetectorRef).markForCheck());
      lastFixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      lastFixture.detectChanges();
    }
    return root;
  };
  const metadata = (): unknown[] => lastFixture.debugElement.queryAll(By.css('app-metadata-viewer')).map((e) => e.nativeElement.data);
  const link = `a[title="${TARGET}i0"]`;
  const OWN = ['own title', 'own trait', 'own protocol', 'own note'];
  const THEIRS = ['its title', 'its trait', 'its protocol', 'its note'];
  const listAll = { parents: [idOf('12'), idOf('34')] };

  it('the fields of the fixtures are details the page shows', async () => {
    const root = await settled(render(inscriptionWith(details('its', '34'), BODY), 900000, undefined, listAll));
    THEIRS.forEach((text) => expect(root.textContent).toContain(text));
    expect(metadata()).toEqual([{ Artist: 'its meta' }]);
    expect(root.querySelector('[data-testid="parents-listed"] a')?.getAttribute('title')).toBe(idOf('34'));
    expect(root.querySelectorAll(`a[title="${idOf('34')}"]`).length).toBe(2); // the parent and the gallery item
  });

  it('nothing of the delegate but its content and the link to it', async () => {
    const root = await settled(render(inscriptionWith(VALID_DELEGATE, ''), 900000, target(details('its', '34')), listAll));
    THEIRS.forEach((text) => expect(root.textContent).not.toContain(text));
    expect(metadata()).toEqual([]);
    expect(root.querySelector('[data-testid^="parents-"]')).toBeNull();
    expect(Array.from(root.querySelectorAll('a[title]')).map((a) => a.getAttribute('title'))).toEqual([`${TARGET}i0`]);
    expect(root.querySelectorAll('app-preview-viewer').length).toBe(1);
    expect(root.querySelector('app-inscription-viewer app-preview-viewer')).not.toBeNull();
    expect(root.querySelector('[data-testid="inscription-content-size"]')?.textContent?.trim()).toBe('No body');
  });

  it('all of its own, and still nothing of the delegate', async () => {
    const root = await settled(render(inscriptionWith(VALID_DELEGATE + details('own', '12'), ''), 900000, target(details('its', '34')), listAll));
    OWN.forEach((text) => expect(root.textContent).toContain(text));
    THEIRS.forEach((text) => expect(root.textContent).not.toContain(text));
    // The type of the content shown, which is the delegate's.
    expect(Array.from(root.querySelectorAll('span[title="Content Type"]')).map((e) => e.textContent)).toEqual(['text/html']);
    expect(metadata()).toEqual([{ Artist: 'own meta' }]);
    expect(Array.from(root.querySelectorAll('[data-testid="parents-listed"] a')).map((a) => a.getAttribute('title'))).toEqual([idOf('12')]);
    expect(root.querySelector(`a[title="${idOf('34')}"]`)).toBeNull();
    expect(root.querySelectorAll('table a[href^="/content/"]').length).toBe(1);
    expect(root.querySelector('table a[href^="/content/"]')?.getAttribute('href')).toBe(`/content/${'ab'.repeat(32)}i0`);
    expect(root.querySelector('table a[href^="/preview/"]')?.getAttribute('href')).toBe(`/preview/${'ab'.repeat(32)}i0`);
  });

  it('a parent of its own that ord does not list is a claim, whatever parent the delegate has', async () => {
    const root = await settled(render(inscriptionWith(VALID_DELEGATE + parent('12'), ''), 900000, target(parent('34')), { parents: [idOf('34')] }));
    expect(root.querySelector('[data-testid="parents-listed"]')).toBeNull();
    expect(root.querySelector('[data-testid="parents-claimed"] a')?.getAttribute('title')).toBe(idOf('12'));
  });

  it('its own details stand there while the delegate loads, and when it cannot be read', async () => {
    for (const delegate of [NEVER, throwError(() => new HttpErrorResponse({ status: 404 }))]) {
      const root = await settled(render(inscriptionWith(VALID_DELEGATE + details('own', '12'), ''), 900000,
        (txid) => txid === TARGET ? delegate : of({ vin: [], vout: [], status: { confirmed: true, block_height: 900000 } }), listAll));
      OWN.forEach((text) => expect(root.textContent).toContain(text));
      expect(metadata()).toEqual([{ Artist: 'own meta' }]);
      expect(root.querySelector('[data-testid="parents-listed"] a')?.getAttribute('title')).toBe(idOf('12'));
      expect(root.querySelector(link)).not.toBeNull();
      TestBed.resetTestingModule();
    }
  });

  it('a body of its own is not shown as content, as ord\'s /content answers with the delegate\'s', async () => {
    const root = await settled(render(inscriptionWith(VALID_DELEGATE, '00' + push(hex('840000.bitmap'))), 900000, target('')));
    expect(root.querySelectorAll('app-preview-viewer, app-code-viewer, app-json-viewer').length).toBe(1);
    expect(root.querySelector('app-inscription-viewer app-preview-viewer')).not.toBeNull();
    expect(root.querySelector('app-bitmap-viewer')).toBeNull();
    expect(root.querySelector('[data-testid="inscription-content-size"]')?.innerHTML).toContain('13 B');
  });

  it('a bitmap claim of the delegate is not one of this inscription', async () => {
    const root = await settled(render(inscriptionWith(VALID_DELEGATE, ''), 900000, target('', '00' + push(hex('790000.bitmap')), 'text/plain')));
    expect(root.querySelector('[data-testid="bitmap-claim"], app-bitmap-viewer')).toBeNull();
  });

  it('without details there is the content and the link, nothing else', async () => {
    const root = render(inscriptionWith(VALID_DELEGATE + details('own', '12'), ''), 900000, target(details('its', '34')), listAll);
    lastFixture.componentInstance.showDetails = false;
    await settled(root);
    [...OWN, ...THEIRS].forEach((text) => expect(root.textContent).not.toContain(text));
    expect(root.querySelector('table, app-metadata-viewer, [data-testid^="parents-"]')).toBeNull();
    expect(root.querySelector('app-inscription-viewer app-preview-viewer')).not.toBeNull();
    expect(root.querySelector(link)).not.toBeNull();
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

describe('InscriptionViewerComponent: the inscription the transaction created or will create, in its tense', () => {
  afterEach(() => TestBed.resetTestingModule());
  const sentence = (root: HTMLElement): string =>
    (root.querySelector('[data-testid="inscription-creation"]')?.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim();
  const tx = (status: unknown) => () => of({ vin: [], vout: [], status });

  it('in the mempool: will create an inscription once it confirms', () => {
    expect(sentence(render(inscriptionWith('', BODY), 0, tx({ confirmed: false })))).toBe('This transaction will create an inscription once it confirms.');
  });

  it('in a block, ord lists it: created inscription #N, a cursed one with its negative number', () => {
    expect(sentence(render(inscriptionWith('', BODY), 900000, undefined, { number: 4711 }))).toBe('This transaction created inscription #4711.');
    TestBed.resetTestingModule();
    expect(sentence(render(inscriptionWith('', BODY), 900000, undefined, { number: -12 }))).toBe('This transaction created inscription #-12.');
  });

  it('in a block ord has not indexed yet: created an inscription, ord has not numbered it yet', () => {
    expect(sentence(render(inscriptionWith('', BODY), 979349, undefined, { number: null, indexedHeight: 979348 })))
      .toBe('This transaction created an inscription. ord has not indexed it yet.');
  });

  it('in a block ord has indexed, and ord lists none: says so, claims nothing', () => {
    expect(sentence(render(inscriptionWith('', BODY), 900000, undefined, { number: null, indexedHeight: 979348 })))
      .toBe('This transaction carries an inscription envelope, but ord lists no inscription for it.');
  });

  it('in a block, ord does not answer: created an inscription, its number could not be looked up', () => {
    expect(sentence(render(inscriptionWith('', BODY), 900000, undefined, { number: 'down' })))
      .toBe('This transaction created an inscription. Its number could not be looked up.');
  });

  it('a delegate\'s own viewer says nothing about creation: only the inscription of this transaction does', () => {
    const ct = hex('text/plain');
    const delegateScript = '0063' + '03' + hex('ord') + '0101' + (ct.length / 2).toString(16).padStart(2, '0') + ct + BODY + '68';
    const txs = (txid: string) => of(txid === TARGET
      ? { txid: TARGET, vin: [{ witness: [delegateScript, 'c0' + '11'.repeat(32)] }], vout: [], status: { confirmed: true, block_height: 800000 } }
      : { vin: [], vout: [], status: { confirmed: true, block_height: 900000 } });
    const root = render(inscriptionWith(VALID_DELEGATE, BODY), 900000, txs, { number: 4711 });
    expect(root.querySelectorAll('app-inscription-viewer').length).toBe(1);
    expect(root.querySelectorAll('[data-testid="inscription-creation"]').length).toBe(1);
    expect(sentence(root)).toBe('This transaction created inscription #4711.');
  });

  it('the sentence stands under the heading, as in the rune and cat viewers', () => {
    const plain = render(inscriptionWith('', BODY), 900000, undefined, { number: 4711 }).textContent ?? '';
    expect(plain.indexOf('◉ Inscription:')).toBeGreaterThanOrEqual(0);
    expect(plain.indexOf('◉ Inscription:')).toBeLessThan(plain.indexOf('This transaction created inscription #4711.'));
  });

  it('without details there is no sentence', () => {
    TestBed.configureTestingModule({
      declarations: [InscriptionViewerComponent, RelativeUrlStubPipe, BytesStubPipe, PropertiesStubPipe],
      providers: [
        { provide: ElectrsApiService, useValue: { getTransaction$: tx({ confirmed: false }) } },
        { provide: OrdApiService, useValue: { getInscriptionNumber: () => of(1), getIndexedHeight: () => of(1) } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(InscriptionViewerComponent);
    fixture.componentInstance.parsedInscription = inscriptionWith('', BODY);
    fixture.detectChanges();
    expect(sentence(fixture.nativeElement as HTMLElement)).toBe('');
  });
});

describe('InscriptionViewerComponent properties (tag 17) in pages', () => {
  afterEach(() => TestBed.resetTestingModule());

  /** What the parser returns for tag 17, on an inscription that carries nothing else. */
  const withTraits = (id: string, n: number): ParsedInscription => {
    const inscription = inscriptionWith('', BODY);
    return { ...inscription, uniqueId: id, getProperties: () => Promise.resolve({ title: 'T', traits: Array.from({ length: n }, (_, i) => [`${id} ${i}`, 'v']) }) } as unknown as ParsedInscription;
  };
  const page = (root: HTMLElement, label: string): HTMLElement => Array.from(root.querySelectorAll<HTMLElement>('app-list-pager a.page-link')).find((a) => a.textContent?.trim().startsWith(label))!;
  const names = (root: HTMLElement): string[] => Array.from(root.querySelectorAll('td > code')).map((e) => e.textContent ?? '');

  it('thousands of traits show one page of rows, the next page the next ones, another inscription its first', async () => {
    const root = render(withTraits('a', 5000));
    const fixture = lastFixture;
    const settle = async () => { fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    expect(names(root)).toEqual(Array.from({ length: 20 }, (_, i) => `a ${i}`));
    page(root, '2').click();
    await settle();
    expect(names(root)).toEqual(Array.from({ length: 20 }, (_, i) => `a ${20 + i}`));
    fixture.componentInstance.parsedInscription = withTraits('b', 30);
    await settle();
    expect(names(root)[0]).toBe('b 0');
  });
});

// Anyone can write any id into the parent field. ord lists a parent only when
// the transaction moved or created it, and only then the page calls it one.
describe('InscriptionViewerComponent parents: listed by ord, or claimed', () => {
  afterEach(() => TestBed.resetTestingModule());

  /** Tag 3 with the txid of `n` in every byte, index 0. */
  const field = (n: number): string => '0103' + '20' + n.toString(16).padStart(2, '0').repeat(32);
  const id = (n: number): string => n.toString(16).padStart(2, '0').repeat(32) + 'i0';
  const claiming = (...ns: number[]): ParsedInscription => inscriptionWith(ns.map(field).join(''), BODY);
  const group = (root: HTMLElement, name: string) => {
    const e = root.querySelector(`[data-testid="parents-${name}"]`);
    return e && { label: e.querySelector('[data-testid="parents-label"]')?.textContent?.trim(), ids: Array.from(e.querySelectorAll('a[title]')).map((a) => a.getAttribute('title')) };
  };

  it('one parent ord lists is the parent', () => {
    const root = render(claiming(0x12), 900000, undefined, { parents: [id(0x12)] });
    expect(group(root, 'listed')).toEqual({ label: 'Parent Inscription', ids: [id(0x12)] });
    expect(group(root, 'claimed')).toBeNull();
  });

  it('a parent ord does not list is a claim', () => {
    const root = render(claiming(0x12), 900000, undefined, { parents: [] });
    expect(group(root, 'listed')).toBeNull();
    expect(group(root, 'claimed')).toEqual({ label: 'Claims parent (not verified)', ids: [id(0x12)] });
    expect(root.textContent).not.toContain('Parent Inscription');
  });

  it('listed and claimed parents stand apart, a parent named twice once', () => {
    const root = render(claiming(0x12, 0x34, 0x12, 0x56), 900000, undefined, { parents: [id(0x34), id(0x12)] });
    expect(group(root, 'listed')).toEqual({ label: 'Parent Inscriptions', ids: [id(0x12), id(0x34)] });
    expect(group(root, 'claimed')).toEqual({ label: 'Claims parent (not verified)', ids: [id(0x56)] });
  });

  it('several claims', () => {
    expect(group(render(claiming(0x12, 0x34), 900000, undefined, { parents: [] }), 'claimed')).toEqual({ label: 'Claims parents (not verified)', ids: [id(0x12), id(0x34)] });
  });

  it('without an answer from ord every parent is a claim, and before it none is called anything', () => {
    const down = render(claiming(0x12), 900000, undefined, { parents: 'down' });
    expect(group(down, 'claimed')?.ids).toEqual([id(0x12)]);
    // True whether ord denied the parent, did not answer, or does not know the inscription yet.
    expect(down.querySelector('[data-testid="parents-claimed"] fa-icon')?.getAttribute('ngbTooltip')).toBe('Anyone can name any inscription as parent. Only a parent that ord lists is verified.');
    TestBed.resetTestingModule();
    const loading = render(claiming(0x12), 900000, undefined, { parents: 'loading' });
    expect(loading.querySelector('[data-testid="parents-loading"]')).not.toBeNull();
    expect(loading.querySelector('[data-testid^="parents-l"] a, [data-testid="parents-claimed"]')).toBeNull();
  });

  it('hundreds of claims show one page of them', () => {
    const root = render(claiming(...Array.from({ length: 200 }, (_, i) => i + 1)), 900000, undefined, { parents: [] });
    expect(group(root, 'claimed')?.ids).toEqual(Array.from({ length: 20 }, (_, i) => id(i + 1)));
  });

  it('an inscription without a parent field shows nothing about parents', () => {
    expect(render(claiming()).querySelector('[data-testid^="parents-"]')).toBeNull();
  });
});
