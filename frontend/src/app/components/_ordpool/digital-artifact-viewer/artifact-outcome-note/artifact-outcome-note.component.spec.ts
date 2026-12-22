import { TestBed } from '@angular/core/testing';
import { NEVER, Observable, of, throwError } from 'rxjs';

import * as fs from 'fs';
import * as path from 'path';

import { ARTIFACT_OUTCOMES, ArtifactOutcomeKind, ArtifactOutcomeNoteComponent } from './artifact-outcome-note.component';
import { ElectrsApiService } from '../../../../services/electrs-api.service';

const TXID = 'ab'.repeat(32);

function render(tx: () => Observable<unknown>, inputs: Partial<Pick<ArtifactOutcomeNoteComponent, 'carries' | 'decidedBy' | 'outcome'>> = {}): HTMLElement {
  TestBed.configureTestingModule({
    imports: [ArtifactOutcomeNoteComponent],
    providers: [{ provide: ElectrsApiService, useValue: { getTransaction$: tx } }],
  });
  const fixture = TestBed.createComponent(ArtifactOutcomeNoteComponent);
  fixture.componentInstance.txid = TXID;
  fixture.componentInstance.carries = inputs.carries ?? 'a SRC-20 operation';
  fixture.componentInstance.decidedBy = inputs.decidedBy ?? 'the Stamps indexer';
  if (inputs.outcome) { fixture.componentInstance.outcome = inputs.outcome; }
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const text = (root: HTMLElement): string =>
  (root.querySelector('[data-testid="artifact-outcome-note"]')?.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim();

describe('ArtifactOutcomeNoteComponent: an artifact a foreign indexer decides, in the tense of its transaction', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('in the mempool: carries it, and once it confirms the indexer decides', () => {
    expect(text(render(() => of({ status: { confirmed: false } }))))
      .toBe('This transaction carries a SRC-20 operation. Once it confirms, whether it counts is decided by the Stamps indexer, which ordpool does not run.');
  });

  it('in a block: carried it, and the indexer decided, a past we cannot see', () => {
    expect(text(render(() => of({ status: { confirmed: true, block_height: 900000 } }))))
      .toBe('This transaction carried a SRC-20 operation. Whether it counted is decided by the Stamps indexer, which ordpool does not run.');
  });

  it('our backend did not answer: no tense claimed', () => {
    expect(text(render(() => throwError(() => new Error('down')))))
      .toBe('This transaction carries a SRC-20 operation. Whether it counts is decided by the Stamps indexer, which ordpool does not run.');
  });

  it('a runtime decides what a call does, not whether it counts', () => {
    expect(text(render(() => of({ status: { confirmed: true, block_height: 900000 } }), { carries: 'a call to an Alkanes contract', decidedBy: 'the Alkanes runtime', outcome: 'effect' })))
      .toBe('This transaction carried a call to an Alkanes contract. What it did is decided by the Alkanes runtime, which ordpool does not run.');
    TestBed.resetTestingModule();
    expect(text(render(() => of({ status: { confirmed: false } }), { carries: 'a call to an Alkanes contract', decidedBy: 'the Alkanes runtime', outcome: 'effect' })))
      .toBe('This transaction carries a call to an Alkanes contract. Once it confirms, what it does is decided by the Alkanes runtime, which ordpool does not run.');
  });

  it('while the transaction loads: a loader, no sentence that changes afterwards', () => {
    const root = render(() => NEVER);
    expect(text(root)).toBe('');
    expect(root.querySelector('[data-testid="artifact-outcome-note"] .skeleton-loader')).not.toBeNull();
  });
});

describe('ARTIFACT_OUTCOMES and its wiring into the viewers', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('names who decides each artifact', () => {
    expect(ARTIFACT_OUTCOMES).toEqual({
      stamp: { carries: 'a Stamp', decidedBy: 'the Stamps indexer', outcome: 'counts' },
      src20: { carries: 'a SRC-20 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
      src721: { carries: 'a SRC-721 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
      src101: { carries: 'a SRC-101 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
      counterparty: { carries: 'a Counterparty message', decidedBy: 'a Counterparty node', outcome: 'counts' },
      atomical: { carries: 'an Atomicals operation', decidedBy: 'the Atomicals indexer', outcome: 'counts' },
      alkanes: { carries: 'a call to an Alkanes contract', decidedBy: 'the Alkanes runtime', outcome: 'effect' },
    });
  });

  it('kind sets the sentence from the table', () => {
    TestBed.configureTestingModule({
      imports: [ArtifactOutcomeNoteComponent],
      providers: [{ provide: ElectrsApiService, useValue: { getTransaction$: () => of({ status: { confirmed: true, block_height: 1 } }) } }],
    });
    const fixture = TestBed.createComponent(ArtifactOutcomeNoteComponent);
    fixture.componentInstance.kind = 'counterparty';
    fixture.componentInstance.txid = TXID;
    fixture.detectChanges();
    expect(text(fixture.nativeElement as HTMLElement))
      .toBe('This transaction carried a Counterparty message. Whether it counted is decided by a Counterparty node, which ordpool does not run.');
  });

  // Each viewer shows the note under its details, with its own kind. The
  // template is read as written: the visual check renders it.
  it.each(Object.keys(ARTIFACT_OUTCOMES) as ArtifactOutcomeKind[])('the %s viewer carries the note for its kind', (kind) => {
    const dir = kind === 'alkanes' ? 'alkanes-viewer' : `${kind}-viewer`;
    const html = fs.readFileSync(path.join(__dirname, '..', dir, `${dir.replace('-viewer', '')}-viewer.component.html`), 'utf8');
    expect(html).toMatch(new RegExp(`<app-artifact-outcome-note[^>]*\\[kind\\]="'${kind}'"`));
  });
});

// Labitbu: the collection is closed (the maintainer: by the lore no new one
// can appear), so the viewer speaks only in the past.
describe('the Labitbu viewer speaks only in the past tense', () => {
  it('says the transaction revealed a Labitbu, and has no future form', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'labitbu-viewer', 'labitbu-viewer.component.html'), 'utf8');
    expect(html).toMatch(/<p [^>]*data-testid="labitbu-past">This transaction revealed a Labitbu\.<\/p>/);
    expect(html).not.toMatch(/will |once it confirms/);
  });
});
