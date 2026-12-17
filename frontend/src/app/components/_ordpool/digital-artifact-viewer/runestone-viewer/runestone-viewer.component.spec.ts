// ordpool-sdk's barrel drags browser-only deps into jest; `/rune` is the
// dependency-free subpath with the real formatRunePile (see rune-label.helper.spec.ts).
jest.mock('ordpool-sdk', () => ({
  formatRunePile: jest.requireActual('ordpool-sdk/rune').formatRunePile,
  parseOrdJson: jest.requireActual('ordpool-sdk/rune').parseOrdJson,
  formatRuneAmount: jest.requireActual('ordpool-sdk/rune').formatRuneAmount,
}));

import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';
import { DigitalArtifactType, ParsedRunestone } from 'ordpool-parser';

import { COMPACT_EDICT_ROWS, RunestoneViewerComponent } from './runestone-viewer.component';
import { BigIntFormatterPipe } from './big-int-formatter.pipe';
import { RunestoneIdToLinkComponent } from './runestone-id-to-link.component';
import { OrdApiService, OrdApiRune, RuneLookup } from '../../../../services/ordinals/ord-api.service';
import { ElectrsApiService } from '../../../../services/electrs-api.service';

@Pipe({ name: 'relativeUrl', standalone: false })
class RelativeUrlStubPipe implements PipeTransform { transform(v: string): string { return v; } }
@Pipe({ name: 'numberSuffix', standalone: false })
class NumberSuffixStubPipe implements PipeTransform { transform(v: unknown): string { return String(v); } }

const NBSP = ' ';
const TXID = '9327998a4aee68a6792db8b00540976ebf81b32ef3c0fd52a43d4ce1e3c5cf11';

// Shapes captured from https://ord.ordpool.space (Accept: application/json),
// 2026-12-09: `/tx/<txid>` carries `etching` (spaced name or null);
// `/rune/<id>` carries `entry` with `terms` null for a rune without a mint.
function rune(entry: Partial<OrdApiRune['entry']>): OrdApiRune {
  return {
    id: '840000:65', mintable: false, parent: null,
    entry: {
      block: 840000, burned: 0n, divisibility: 0, etching: TXID, mints: 5, number: 1, premine: 0n,
      spaced_rune: 'COOK•THE•MEMPOOL', symbol: '🍳', timestamp: 0, turbo: false,
      terms: { amount: 210n, cap: 100000000n, height: [844032, 848064], offset: [null, null] },
      ...entry,
    } as OrdApiRune['entry'],
  };
}

interface World {
  height: number | 'unconfirmed';
  outputs?: number;
  ordEtching?: string | null;
  runes?: Record<string, OrdApiRune | null>;
}

function render(runestone: ParsedRunestone['runestone'], cenotaph: ParsedRunestone['cenotaph'], world: World, showDetails = true): HTMLElement {
  const ordApi = {
    getIndexedHeight: () => of(979348),
    getTxEtching: () => (world.ordEtching === undefined ? throwError(() => new Error('down')) : of(world.ordEtching)),
    getRuneLookup: (block: number | bigint, tx: number): Observable<RuneLookup> => {
      const found = world.runes?.[`${block}:${tx}`];
      return found === undefined
        ? throwError(() => new HttpErrorResponse({ status: 503 }))
        : of({ rune: found });
    },
  };
  const electrs = {
    getTransaction$: () => of({
      status: world.height === 'unconfirmed' ? { confirmed: false } : { confirmed: true, block_height: world.height },
      vout: new Array(world.outputs ?? 3).fill({}),
    }),
  };
  TestBed.configureTestingModule({
    declarations: [RunestoneViewerComponent, RunestoneIdToLinkComponent, BigIntFormatterPipe, RelativeUrlStubPipe, NumberSuffixStubPipe],
    providers: [
      { provide: OrdApiService, useValue: ordApi },
      { provide: ElectrsApiService, useValue: electrs },
    ],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture: ComponentFixture<RunestoneViewerComponent> = TestBed.createComponent(RunestoneViewerComponent);
  fixture.componentInstance.showDetails = showDetails;
  fixture.componentInstance.parsedRunestone = {
    type: DigitalArtifactType.Runestone, uniqueId: `runestone-${TXID}`, transactionId: TXID, runestone, cenotaph,
  } as ParsedRunestone;
  fixture.detectChanges();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

// Collapses only ASCII whitespace: `\s` would also eat the U+00A0 ord puts before a symbol.
const text = (root: HTMLElement, testid: string): string =>
  Array.from(root.querySelectorAll(`[data-testid="${testid}"]`)).map((e) => (e.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim()).join(' | ');

// The two lines of an attempt: the sentence before the line break and the one after it.
const lines = (root: HTMLElement, testid: string): string[] => {
  const el = root.querySelector(`[data-testid="${testid}"]`);
  const html = el?.innerHTML ?? '';
  return html.split(/<br[^>]*data-testid="rune-pending-break"[^>]*>/).map((part) => {
    const div = document.createElement('div');
    div.innerHTML = part;
    return (div.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim();
  });
};

describe('RunestoneViewerComponent: etchings (mapping B-08, B-11, B-12, B-15)', () => {
  it('FE-05: says the runestone creates the rune only when ord names it', () => {
    const root = render({ etching: { runeName: 'COOK•THE•MEMPOOL', divisibility: 0, terms: { amount: 210n, cap: 100000000n } } } as never, null,
      { height: 840000, ordEtching: 'COOK•THE•MEMPOOL' });
    expect(text(root, 'rune-etching-outcome')).toBe('This runestone creates the Rune COOK•THE•MEMPOOL with the following properties:');
  });

  it('says a rejected etching creates no rune', () => {
    const root = render({ etching: { runeName: 'A', divisibility: 0 } } as never, null, { height: 840000, ordEtching: null });
    expect(text(root, 'rune-etching-outcome')).toContain('the protocol rejected the etching: it creates no rune');
    expect(text(root, 'rune-etching-outcome')).not.toContain('creates the Rune');
  });

  it('an unconfirmed etching is an attempt that ord decides once it confirms', () => {
    const root = render({ etching: { runeName: 'A', divisibility: 0 } } as never, null, { height: 'unconfirmed', ordEtching: null });
    expect(text(root, 'rune-etching-outcome')).toBe('This runestone attempts to etch the Rune A. ord decides whether the etching is valid once the transaction confirms. Its properties:');
    expect(lines(root, 'rune-etching-outcome'))
      .toEqual(['This runestone attempts to etch the Rune A.', 'ord decides whether the etching is valid once the transaction confirms. Its properties:']);
  });

  it('a confirmed etching that ord has not indexed yet waits for ord, not for the confirmation', () => {
    const root = render({ etching: { runeName: 'COOK•THE•MEMPOOL', divisibility: 0 } } as never, null, { height: 979349, ordEtching: null });
    expect(text(root, 'rune-etching-outcome'))
      .toBe('This runestone attempts to etch the Rune COOK•THE•MEMPOOL. ord decides whether the etching is valid once it has indexed this transaction. Its properties:');
  });

  it('an unnamed etching attempts to etch a Rune, without a name', () => {
    const root = render({ etching: { divisibility: 0 } } as never, null, { height: 'unconfirmed', ordEtching: null });
    expect(text(root, 'rune-etching-outcome'))
      .toBe('This runestone attempts to etch a Rune. ord decides whether the etching is valid once the transaction confirms. Its properties:');
  });

  it('RUN-08: shows the reserved name ord assigned to an unnamed etching', () => {
    const root = render({ etching: { divisibility: 0 } } as never, null, { height: 840000, ordEtching: 'AAAAAAAAAAAAAAAAAAAAAAAAABCD' });
    expect(text(root, 'rune-etching-name')).toBe('AAAAAAAAAAAAAAAAAAAAAAAAABCD (reserved name)');
  });

  it('FE-04: shows a missing cap as 0, a missing premine as 0, and amounts the way ord renders them', () => {
    const root = render({ etching: { runeName: 'R', divisibility: 2, symbol: '🧿', terms: { amount: 150n } } } as never, null,
      { height: 840000, ordEtching: 'R' });
    expect(text(root, 'rune-etching-cap')).toBe('0');
    expect(text(root, 'rune-etching-premine')).toBe(`0${NBSP}🧿`);
    expect(text(root, 'rune-etching-amount')).toBe(`1.5${NBSP}🧿`);
  });
});

describe('RunestoneViewerComponent: mints (mapping B-05, B-07, B-09)', () => {
  const mint = { mint: { block: 840000n, tx: 65 } } as never;

  it('shows the minted amount when ord shows the mint was open and below its cap', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-mint-effect')).toBe('210 🍳 COOK•THE•MEMPOOL');
  });

  it('FE-02: a rune without terms: no effect, and no TypeError (live /rune/840000:28)', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': rune({ terms: null }) } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: 🍳 COOK•THE•MEMPOOL has no open mint.');
  });

  it('a mint after the window closed has no effect', () => {
    const root = render(mint, null, { height: 848064, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: the mint of 🍳 COOK•THE•MEMPOOL closed at block 848064.');
  });

  it('a mint of an id no rune has: no effect, no endless skeleton (live 8400000:1)', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': null } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: no rune has the id 840000:65.');
    expect(root.querySelector('[data-testid="rune-mint-effect"] .skeleton-loader')).toBeNull();
  });

  it('unknown, not a guess, when ord does not answer or the tx is unconfirmed', () => {
    expect(text(render(mint, null, { height: 845000 }), 'rune-mint-effect'))
      .toBe('This runestone attempts to mint 840000:65. Whether the mint is valid could not be looked up.');
    TestBed.resetTestingModule();
    expect(text(render(mint, null, { height: 'unconfirmed', runes: { '840000:65': rune({}) } }), 'rune-mint-effect'))
      .toBe('This runestone attempts to mint 🍳 COOK•THE•MEMPOOL. ord decides whether the mint is valid once the transaction confirms.');
    TestBed.resetTestingModule();
    const indexing = render(mint, null, { height: 979349, runes: { '840000:65': rune({}) } });
    expect(text(indexing, 'rune-mint-effect'))
      .toBe('This runestone attempts to mint 🍳 COOK•THE•MEMPOOL. ord decides whether the mint is valid once it has indexed this transaction.');
    expect(lines(indexing, 'rune-mint-effect'))
      .toEqual(['This runestone attempts to mint 🍳 COOK•THE•MEMPOOL.', 'ord decides whether the mint is valid once it has indexed this transaction.']);
  });
});

describe('RunestoneViewerComponent: edicts (mapping B-06)', () => {
  it('IDX-12: 0:0 names the etched rune, amount 0 is all remaining, output == outputs is every output', () => {
    const root = render({
      etching: { runeName: 'R', divisibility: 1, symbol: 'Z' },
      edicts: [{ id: { block: 0n, tx: 0 }, amount: 0n, output: 2 }, { id: { block: 0n, tx: 0 }, amount: 25n, output: 1 }],
    } as never, null, { height: 840000, outputs: 2, ordEtching: 'R' });
    expect(text(root, 'rune-edict-amount')).toBe(`All remaining | Up to 2.5${NBSP}Z`);
    expect(text(root, 'rune-edict-output')).toBe('Every output except OP_RETURN | 1');
    expect(root.textContent).not.toContain('no such rune');
  });

  it('an edict for an id no rune has is ignored, with no endless skeleton', () => {
    const root = render({ edicts: [{ id: { block: 840000n, tx: 65 }, amount: 5n, output: 1 }] } as never, null,
      { height: 840000, runes: { '840000:65': null } });
    expect(text(root, 'rune-edict-amount')).toBe('Ignored: no such rune');
  });

  describe('the compact view (the block graph tooltip)', () => {
    const edicts = (n: number) => Array.from({ length: n }, (_, i) => ({ id: { block: 0n, tx: 0 }, amount: BigInt(i + 1), output: 1 }));
    const world: World = { height: 840000, outputs: 2, ordEtching: 'R' };
    const etching = { runeName: 'R', divisibility: 0, symbol: 'Z' };

    it(`shows the first ${COMPACT_EDICT_ROWS} of 13 edicts and counts the rest`, () => {
      const root = render({ etching, edicts: edicts(13) } as never, null, world, false);
      expect(root.querySelectorAll('[data-testid="rune-edict"]').length).toBe(COMPACT_EDICT_ROWS);
      expect(text(root, 'rune-edicts-more')).toBe(`+ ${13 - COMPACT_EDICT_ROWS} more edicts`);
      expect(text(root, 'rune-edict-amount')).toBe(`Up to 1${NBSP}Z | Up to 2${NBSP}Z | Up to 3${NBSP}Z`);
    });

    it(`shows ${COMPACT_EDICT_ROWS} edicts without a count`, () => {
      const root = render({ etching, edicts: edicts(COMPACT_EDICT_ROWS) } as never, null, world, false);
      expect(root.querySelectorAll('[data-testid="rune-edict"]').length).toBe(COMPACT_EDICT_ROWS);
      expect(root.querySelector('[data-testid="rune-edicts-more"]')).toBeNull();
    });

    it('the detail view (transaction page) shows every edict', () => {
      const root = render({ etching, edicts: edicts(13) } as never, null, world, true);
      expect(root.querySelectorAll('[data-testid="rune-edict"]').length).toBe(13);
      expect(root.querySelector('[data-testid="rune-edicts-more"]')).toBeNull();
    });
  });

  it('0:0 without an etching is ignored, as ord skips it', () => {
    const root = render({ edicts: [{ id: { block: 0n, tx: 0 }, amount: 5n, output: 1 }] } as never, null, { height: 840000 });
    expect(text(root, 'rune-edict-amount')).toBe('Ignored: no rune is etched here');
  });
});

describe('RunestoneViewerComponent: cenotaphs and empty runestones (mapping B-13, B-14)', () => {
  it('IDX-17: shows the rune a cenotaph still etches and the mint it burns', () => {
    const root = render(null, { flaws: ['unrecognized_even_tag'], etching: 'NAME', mint: { block: 840000n, tx: 65 } } as never,
      { height: 845000, ordEtching: 'NAME', runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching')).toBe('It still etches the Rune NAME, with no supply.');
    expect(text(root, 'rune-cenotaph-mint')).toBe(`Its mint of 🍳 COOK•THE•MEMPOOL counts against the cap, and the 210 it mints are burned.`);
  });

  it('a cenotaph ord has not decided yet attempts its etching and mint, and says what ord decides', () => {
    const cenotaph = { flaws: ['unrecognized_even_tag'], etching: 'NAME', mint: { block: 840000n, tx: 65 } } as never;
    let root = render(null, cenotaph, { height: 'unconfirmed', ordEtching: null, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching'))
      .toBe('It attempts to etch the Rune NAME. ord decides whether the cenotaph still etches this rune once the transaction confirms.');
    expect(text(root, 'rune-cenotaph-mint'))
      .toBe('It attempts to mint 🍳 COOK•THE•MEMPOOL, and anything minted is burned. ord decides whether the mint counts against the cap once the transaction confirms.');
    TestBed.resetTestingModule();
    root = render(null, cenotaph, { height: 979349, ordEtching: null, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching'))
      .toBe('It attempts to etch the Rune NAME. ord decides whether the cenotaph still etches this rune once it has indexed this transaction.');
    expect(text(root, 'rune-cenotaph-mint')).not.toContain('unknown until');
    expect(lines(root, 'rune-cenotaph-etching'))
      .toEqual(['It attempts to etch the Rune NAME.', 'ord decides whether the cenotaph still etches this rune once it has indexed this transaction.']);
    expect(lines(root, 'rune-cenotaph-mint'))
      .toEqual(['It attempts to mint 🍳 COOK•THE•MEMPOOL, and anything minted is burned.', 'ord decides whether the mint counts against the cap once it has indexed this transaction.']);
  });

  it('ENV-12: shows a valid runestone without instructions', () => {
    const root = render({} as never, null, { height: 840000 });
    expect(text(root, 'rune-empty-runestone')).toContain('Runestone without instructions');
  });
});

// D-06: cosmetic differences to ord, recorded as deliberate; these pin today's rendering.
describe('RunestoneViewerComponent: deliberate cosmetic differences (mapping D-06)', () => {
  it('CEN-01: lists every flaw, where ord keeps the first', () => {
    const root = render(null, { flaws: ['truncated_field', 'unrecognized_even_tag'] } as never, { height: 840000 });
    expect(Array.from(root.querySelectorAll('li')).map((li) => li.textContent?.trim())).toEqual(['truncated field', 'unrecognized even tag']);
  });

  it('CEN-03: names a flaw by its id in words, not by ord\'s Display text', () => {
    const root = render(null, { flaws: ['truncated_field'] } as never, { height: 840000 });
    expect(root.querySelector('li')?.textContent?.trim()).toBe('truncated field');
  });

  it('IDX-11b: shows offset terms relative to the etching block, not as one combined window', () => {
    const root = render({ etching: { runeName: 'R', divisibility: 0, terms: { amount: 1n, cap: 1n, offset: { start: 4032n, end: 8064n } } } } as never, null,
      { height: 840000, ordEtching: 'R' });
    expect(root.textContent).toContain('Etching block + 4032');
    expect(root.textContent).toContain('Etching block + 8064');
  });

  it('IDX-18: shows a missing symbol as "None", where ord shows ¤', () => {
    const root = render({ etching: { runeName: 'R', divisibility: 0 } } as never, null, { height: 840000, ordEtching: 'R' });
    expect(root.textContent?.replace(/[ \t\r\n]+/g, ' ')).toContain('Symbol None');
  });
});
