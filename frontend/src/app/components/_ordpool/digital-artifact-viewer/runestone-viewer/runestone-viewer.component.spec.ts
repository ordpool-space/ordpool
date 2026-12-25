// ordpool-sdk's barrel drags browser-only deps into jest; `/rune` is the
// dependency-free subpath with the real formatRunePile (see rune-label.helper.spec.ts).
jest.mock('ordpool-sdk', () => ({
  formatRunePile: jest.requireActual('ordpool-sdk/rune').formatRunePile,
  parseOrdJson: jest.requireActual('ordpool-sdk/rune').parseOrdJson,
  formatRuneAmount: jest.requireActual('ordpool-sdk/rune').formatRuneAmount,
  formatCount: jest.requireActual('ordpool-sdk/format').formatCount,
}));

import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { NEVER, Observable, of, Subject, throwError } from 'rxjs';
import { DigitalArtifactType, ParsedRunestone } from 'ordpool-parser';

import { COMPACT_EDICT_ROWS, RunestoneViewerComponent } from './runestone-viewer.component';
import { RunestoneIdToLinkComponent } from './runestone-id-to-link.component';
import { OrdApiService, OrdApiRune, RuneLookup } from '../../../../services/ordinals/ord-api.service';
import { ElectrsApiService } from '../../../../services/electrs-api.service';
import { ORDPOOL_FORMAT_PIPES } from '../../formats.pipe';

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
  /** `'loading'`: our backend has not answered yet */
  height: number | 'unconfirmed' | 'loading';
  outputs?: number;
  ordEtching?: string | null;
  runes?: Record<string, OrdApiRune | null>;
  /** vouts that are OP_RETURN */
  opReturn?: number[];
  /** ord's `/output/<txid>:<vout>`: balances, `null` (404), `'down'` */
  outputRunes?: Record<number, { spent: boolean; runes: Record<string, { amount: string; divisibility: number; symbol: string | null }> } | null | 'down'>;
}

function render(runestone: ParsedRunestone['runestone'], cenotaph: ParsedRunestone['cenotaph'], world: World, showDetails = true): HTMLElement {
  const ordApi = {
    getIndexedHeight: () => of(979348),
    getOutputRunes: (outpoint: string) => {
      const answer = world.outputRunes?.[Number(outpoint.split(':')[1])];
      return answer === 'down' || answer === undefined ? throwError(() => new Error('down')) : of(answer === null ? null : { indexed: true, ...answer });
    },
    getTxEtching: () => (world.ordEtching === undefined ? throwError(() => new Error('down')) : of(world.ordEtching)),
    getRuneLookup: (block: number | bigint, tx: number): Observable<RuneLookup> => {
      const found = world.runes?.[`${block}:${tx}`];
      return found === undefined
        ? throwError(() => new HttpErrorResponse({ status: 503 }))
        : of({ rune: found });
    },
  };
  const electrs = {
    getTransaction$: () => world.height === 'loading' ? NEVER : of({
      status: world.height === 'unconfirmed' ? { confirmed: false } : { confirmed: true, block_height: world.height },
      vout: Array.from({ length: world.outputs ?? 3 }, (_, i) => (world.opReturn?.includes(i) ? { scriptpubkey_type: 'op_return' } : {})),
    }),
  };
  TestBed.configureTestingModule({
      imports: [...ORDPOOL_FORMAT_PIPES],
    declarations: [RunestoneViewerComponent, RunestoneIdToLinkComponent, RelativeUrlStubPipe, NumberSuffixStubPipe],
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
  it('FE-05: says the runestone etched the rune only when ord names it', () => {
    const root = render({ etching: { runeName: 'COOK•THE•MEMPOOL', divisibility: 0, terms: { amount: 210n, cap: 100000000n } } } as never, null,
      { height: 840000, ordEtching: 'COOK•THE•MEMPOOL' });
    expect(text(root, 'rune-etching-outcome')).toBe('This runestone etched the Rune COOK•THE•MEMPOOL with the following properties:');
  });

  it('says a rejected etching tried and created no rune, in the past tense', () => {
    const root = render({ etching: { runeName: 'A', divisibility: 0 } } as never, null, { height: 840000, ordEtching: null });
    expect(text(root, 'rune-etching-outcome'))
      .toBe('This runestone tried to etch a Rune, but the protocol rejected the etching: it created no rune. Its properties:');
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
      .toBe('This runestone attempted to etch the Rune COOK•THE•MEMPOOL. ord decides whether the etching is valid once it has indexed this transaction. Its properties:');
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
    expect(text(root, 'rune-mint-effect')).toBe('This runestone minted 210 🍳 COOK•THE•MEMPOOL.');
  });

  it('names the minted rune once: no second sentence above the effect', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': rune({}) } });
    expect(root.querySelector('[data-testid="rune-mint-intro"]')).toBeNull();
    const section = root.querySelector('[data-testid="rune-mint-effect"]')?.parentElement?.textContent ?? '';
    expect(section.split('COOK•THE•MEMPOOL').length - 1).toBe(1);
  });

  it('a mint before the window opened had no effect, said in the past tense', () => {
    const root = render(mint, null, { height: 844000, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-mint-effect'))
      .toBe('No effect: the mint of 🍳 COOK•THE•MEMPOOL was not open yet at this block (its mint starts at block 844032).');
  });

  it('a rune whose cap is 0 allowed no mints', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': rune({ terms: { amount: 210n, cap: 0n, height: [null, null], offset: [null, null] } as never }) } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: 🍳 COOK•THE•MEMPOOL allowed no mints.');
  });

  it('FE-02: a rune without terms: no effect, and no TypeError (live /rune/840000:28)', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': rune({ terms: null }) } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: 🍳 COOK•THE•MEMPOOL had no open mint.');
  });

  it('a mint after the window closed has no effect', () => {
    const root = render(mint, null, { height: 848064, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: the mint of 🍳 COOK•THE•MEMPOOL had already closed at block 848064.');
  });

  it('a mint of an id no rune has: no effect, no endless skeleton (live 8400000:1)', () => {
    const root = render(mint, null, { height: 845000, runes: { '840000:65': null } });
    expect(text(root, 'rune-mint-effect')).toBe('No effect: there was no rune with the id 840000:65.');
    expect(root.querySelector('[data-testid="rune-mint-effect"] .skeleton-loader')).toBeNull();
  });

  it('unknown, not a guess, when ord does not answer or the tx is unconfirmed', () => {
    expect(text(render(mint, null, { height: 845000 }), 'rune-mint-effect'))
      .toBe('This runestone attempted to mint 840000:65. Whether the mint is valid could not be looked up.');
    TestBed.resetTestingModule();
    expect(text(render(mint, null, { height: 'unconfirmed', runes: { '840000:65': rune({}) } }), 'rune-mint-effect'))
      .toBe('This runestone attempts to mint 🍳 COOK•THE•MEMPOOL. ord decides whether the mint is valid once the transaction confirms.');
    TestBed.resetTestingModule();
    const indexing = render(mint, null, { height: 979349, runes: { '840000:65': rune({}) } });
    expect(text(indexing, 'rune-mint-effect'))
      .toBe('This runestone attempted to mint 🍳 COOK•THE•MEMPOOL. ord decides whether the mint is valid once it has indexed this transaction.');
    expect(lines(indexing, 'rune-mint-effect'))
      .toEqual(['This runestone attempted to mint 🍳 COOK•THE•MEMPOOL.', 'ord decides whether the mint is valid once it has indexed this transaction.']);
  });
});

// UNCOMMON•GOODS (1:0) is hardcoded in ord (cat21-ord src/index.rs): amount 1,
// cap u128::MAX, open from block 840000 to before block 1050000. Its mint is
// decided by the height alone, so the viewer never waits for ord.
describe('RunestoneViewerComponent: the UNCOMMON•GOODS mint, decided by height without ord', () => {
  const goods = { mint: { block: 1n, tx: 0 } } as never;
  const effect = (world: World): string => text(render(goods, null, world), 'rune-mint-effect');

  it('unconfirmed: will mint 1 once it confirms before block 1050000, said once', () => {
    const root = render(goods, null, { height: 'unconfirmed' });
    expect(text(root, 'rune-mint-effect'))
      .toBe('This runestone will mint 1 ⧉ UNCOMMON•GOODS once the transaction confirms in a block before 1050000.');
    const section = root.querySelector('[data-testid="rune-mint-effect"]')?.parentElement?.textContent ?? '';
    expect(section.split('UNCOMMON•GOODS').length - 1).toBe(1);
  });

  it('confirmed in the window: minted 1, even while ord has not indexed the block or does not answer', () => {
    expect(effect({ height: 845000 })).toBe('This runestone minted 1 ⧉ UNCOMMON•GOODS.');
    TestBed.resetTestingModule();
    expect(effect({ height: 979349 })).toBe('This runestone minted 1 ⧉ UNCOMMON•GOODS.');
  });

  it('a cenotaph\'s UNCOMMON•GOODS mint in the mempool will count and its 1 will be burned', () => {
    const root = render(null, { flaws: ['unrecognized_even_tag'], mint: { block: 1n, tx: 0 } } as never, { height: 'unconfirmed' });
    expect(text(root, 'rune-cenotaph-mint'))
      .toBe('Its mint of ⧉ UNCOMMON•GOODS will count against the cap once the transaction confirms, and the 1 it mints will be burned.');
  });

  it('a cenotaph\'s confirmed UNCOMMON•GOODS mint counted, and its 1 was burned (singular)', () => {
    const root = render(null, { flaws: ['unrecognized_even_tag'], mint: { block: 1n, tx: 0 } } as never, { height: 845000 });
    expect(text(root, 'rune-cenotaph-mint'))
      .toBe('Its mint of ⧉ UNCOMMON•GOODS counted against the cap, and the 1 it minted was burned.');
  });

  it('confirmed at block 1050000 or later: no effect, the mint had closed', () => {
    expect(effect({ height: 1050000 })).toBe('No effect: the mint of ⧉ UNCOMMON•GOODS had already closed at block 1050000.');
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

// What the edicts moved is the indexer's answer: ord's `/output` balances of
// the outputs they name. A spent output's balances are gone from ord's index.
describe('RunestoneViewerComponent: what the edict outputs received, in the tense of the transaction', () => {
  afterEach(() => TestBed.resetTestingModule());
  const goods = { divisibility: 0, symbol: '⧈' };
  const edicts = (outputs: number[]) => ({ edicts: outputs.map((output) => ({ id: { block: 840000n, tx: 65 }, amount: 888n, output })) }) as never;
  const result = (root: HTMLElement): string => text(root, 'rune-edicts-result');
  const lines = (root: HTMLElement): string[] => Array.from(root.querySelectorAll('[data-testid="rune-edict-received"]')).map((e) => (e.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim());

  it('in the mempool: each edict will move up to its amount', () => {
    expect(result(render(edicts([0]), null, { height: 'unconfirmed', runes: { '840000:65': rune({}) } })))
      .toBe('Once the transaction confirms, each edict will move up to its amount, as far as the inputs hold that rune.');
  });

  it('in a block ord has not indexed: not known yet', () => {
    expect(result(render(edicts([0]), null, { height: 979349, runes: { '840000:65': rune({}) } })))
      .toBe('ord has not indexed this transaction yet, so what each output received is not known yet.');
  });

  it('in a block ord has indexed: what each output received, a spent one said as such, no OP_RETURN asked', () => {
    const root = render(edicts([0, 1, 2, 3]), null, {
      height: 845000, outputs: 4, opReturn: [3], runes: { '840000:65': rune({}) },
      outputRunes: {
        0: { spent: false, runes: { 'RSIC•GENESIS•RUNE': { amount: '888', ...goods }, 'PUPS•WORLD•PEACE': { amount: '2042069000000000000000', divisibility: 18, symbol: 'P' } } },
        1: { spent: false, runes: {} },
        2: { spent: true, runes: {} },
      },
    });
    expect(result(root).startsWith('What the outputs received, as ord indexed them:')).toBe(true);
    expect(lines(root).map((l) => (l.startsWith('Output 0 received:') ? 'Output 0 received:' : l))).toEqual([
      'Output 0 received:',
      'Output 1 received no runes.',
      'Output 2 was spent since; ord no longer lists what it received.',
    ]);
    // one rune per line
    expect(Array.from(root.querySelectorAll('[data-testid="rune-edict-received-pile"]')).map((e) => e.textContent?.trim()))
      .toEqual([`888${NBSP}⧈ RSIC•GENESIS•RUNE`, `2042.069${NBSP}P PUPS•WORLD•PEACE`]);
    // the symbol stays apart from the name behind it
    expect(Array.from(root.querySelectorAll('[data-testid="rune-edict-received-pile"] > bdi')).map((e) => e.textContent)).toEqual([`888${NBSP}⧈`, `2042.069${NBSP}P`]);
  });

  it('ord does not answer for an output: that line says so', () => {
    const root = render(edicts([0, 1]), null, { height: 845000, outputs: 2, runes: { '840000:65': rune({}) }, outputRunes: { 0: 'down', 1: null } });
    expect(lines(root)).toEqual(['What output 0 received could not be looked up.', 'What output 1 received could not be looked up.']);
  });

  it('more outputs than it reads: says how many more', () => {
    const root = render(edicts([25]), null, { height: 845000, outputs: 25, runes: { '840000:65': rune({}) }, outputRunes: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, { spent: false, runes: {} }])) });
    expect(lines(root).length).toBe(10);
    expect(text(root, 'rune-edicts-more-outputs')).toBe('And 15 more outputs.');
  });
});

describe('RunestoneViewerComponent: cenotaphs and empty runestones (mapping B-13, B-14)', () => {
  it('IDX-17: shows the rune a cenotaph still etched and the mint it burned, in the past tense', () => {
    const root = render(null, { flaws: ['unrecognized_even_tag'], etching: 'NAME', mint: { block: 840000n, tx: 65 } } as never,
      { height: 845000, ordEtching: 'NAME', runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching')).toBe('It still etched the Rune NAME, with no supply.');
    expect(text(root, 'rune-cenotaph-mint')).toBe(`Its mint of 🍳 COOK•THE•MEMPOOL counted against the cap, and the 210 it minted were burned.`);
  });

  it('a cenotaph whose etching ord rejected and whose mint had no effect says so in the past tense', () => {
    const root = render(null, { flaws: ['unrecognized_even_tag'], etching: 'NAME', mint: { block: 840000n, tx: 65 } } as never,
      { height: 848064, ordEtching: null, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching')).toBe('Its etching of NAME created no rune.');
    expect(text(root, 'rune-cenotaph-mint')).toBe('Its mint of 🍳 COOK•THE•MEMPOOL had no effect.');
  });

  it('a cenotaph ord has not decided yet attempts its etching and mint, and says what ord decides', () => {
    const cenotaph = { flaws: ['unrecognized_even_tag'], etching: 'NAME', mint: { block: 840000n, tx: 65 } } as never;
    let root = render(null, cenotaph, { height: 'unconfirmed', ordEtching: null, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching'))
      .toBe('It attempts to etch the Rune NAME. ord decides whether the cenotaph still etches this rune once the transaction confirms.');
    expect(text(root, 'rune-cenotaph-mint'))
      .toBe('It attempts to mint 🍳 COOK•THE•MEMPOOL, and anything it mints will be burned. ord decides whether the mint counts against the cap once the transaction confirms.');
    TestBed.resetTestingModule();
    root = render(null, cenotaph, { height: 979349, ordEtching: null, runes: { '840000:65': rune({}) } });
    expect(text(root, 'rune-cenotaph-etching'))
      .toBe('It attempted to etch the Rune NAME. ord decides whether the cenotaph still etches this rune once it has indexed this transaction.');
    expect(text(root, 'rune-cenotaph-mint')).not.toContain('unknown until');
    expect(lines(root, 'rune-cenotaph-etching'))
      .toEqual(['It attempted to etch the Rune NAME.', 'ord decides whether the cenotaph still etches this rune once it has indexed this transaction.']);
    expect(lines(root, 'rune-cenotaph-mint'))
      .toEqual(['It attempted to mint 🍳 COOK•THE•MEMPOOL, and anything it minted was burned.', 'ord decides whether the mint counts against the cap once it has indexed this transaction.']);
  });

  it('ENV-12: shows a valid runestone without instructions', () => {
    const root = render({} as never, null, { height: 840000 });
    expect(text(root, 'rune-empty-runestone')).toContain('Runestone without instructions');
    expect(text(root, 'rune-empty-effect'))
      .toBe('Runes in the inputs moved to the first output that is not an OP_RETURN, as if there were no runestone.');
  });

  it('while the transaction is loading, the runestone without instructions and the cenotaph show a loader, not a sentence', () => {
    const empty = render({} as never, null, { height: 'loading' });
    expect(text(empty, 'rune-empty-effect')).toBe('');
    expect(empty.querySelector('[data-testid="rune-empty-effect"] .skeleton-loader')).not.toBeNull();
    TestBed.resetTestingModule();
    const cenotaph = render(null, { flaws: ['unrecognized_even_tag'] } as never, { height: 'loading' });
    expect(text(cenotaph, 'rune-cenotaph-burn')).toBe('');
    expect(cenotaph.querySelector('[data-testid="rune-cenotaph-burn"] .skeleton-loader')).not.toBeNull();
  });

  it('a runestone without instructions, unconfirmed: the runes will move once it confirms', () => {
    const root = render({} as never, null, { height: 'unconfirmed' });
    expect(text(root, 'rune-empty-effect'))
      .toBe('Runes in the inputs will move to the first output that is not an OP_RETURN once the transaction confirms, as if there were no runestone.');
  });

  it('a cenotaph burned the runes of a confirmed transaction and will burn those of an unconfirmed one', () => {
    const cenotaph = { flaws: ['unrecognized_even_tag'] } as never;
    expect(text(render(null, cenotaph, { height: 845000 }), 'rune-cenotaph-burn')).toBe('All Runes in this transaction were burned!');
    TestBed.resetTestingModule();
    expect(text(render(null, cenotaph, { height: 'unconfirmed' }), 'rune-cenotaph-burn'))
      .toBe('All Runes in this transaction will be burned once it confirms!');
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

describe('RunestoneViewerComponent: ord answers in the order that makes them true', () => {
  /** Our ord instance around the moment it indexes block 840000; the height answer arrives when `height` is told to. */
  function setUp(runestone: ParsedRunestone['runestone']) {
    const asked: string[] = [];
    const ord = { height: new Subject<number>(), etching: null as string | null, mints: 5 };
    TestBed.configureTestingModule({
      imports: [...ORDPOOL_FORMAT_PIPES],
      declarations: [RunestoneViewerComponent, RunestoneIdToLinkComponent, RelativeUrlStubPipe, NumberSuffixStubPipe],
      providers: [
        { provide: OrdApiService, useValue: {
          getIndexedHeight: () => { asked.push('height'); return ord.height; },
          getTxEtching: () => { asked.push('etching'); return of(ord.etching); },
          getRuneLookup: (block: bigint, tx: number, options?: { fresh?: boolean }) => {
            if (options?.fresh) asked.push(`fresh ${block}:${tx}`);
            // The plain lookup answers what was kept: a count from before the cap was reached.
            return of({ rune: rune({ mints: options?.fresh ? ord.mints : 5, terms: { amount: 210n, cap: 6n, height: [null, null], offset: [null, null] } }) });
          },
        } },
        { provide: ElectrsApiService, useValue: { getTransaction$: () => of({ status: { confirmed: true, block_height: 840000 }, vout: [{}, {}] }) } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const show = (uniqueId: string) => {
      const fixture = TestBed.createComponent(RunestoneViewerComponent);
      fixture.componentInstance.showDetails = true;
      fixture.componentInstance.parsedRunestone = { type: DigitalArtifactType.Runestone, uniqueId, transactionId: TXID, runestone, cenotaph: undefined } as ParsedRunestone;
      fixture.detectChanges();
      return { fixture, root: fixture.nativeElement as HTMLElement };
    };
    const tell = (fixture: ComponentFixture<RunestoneViewerComponent>, height: number) => {
      ord.height.next(height);
      ord.height.complete();
      fixture.detectChanges();
      fixture.detectChanges();
    };
    return { ord, asked, show, tell };
  }

  it('an etching in a block ord has only just indexed is not called rejected', () => {
    const { ord, asked, show, tell } = setUp({ etching: { runeName: 'FRESH•RUNE', divisibility: 0 } } as never);
    const { fixture, root } = show('a');
    // ord has not answered its height yet, and nothing it judges is read before that.
    expect(asked).toEqual(['height']);
    ord.etching = 'FRESH•RUNE';
    tell(fixture, 840000);
    expect(asked).toEqual(['height', 'etching']);
    expect(text(root, 'rune-etching-outcome')).toBe('This runestone etched the Rune FRESH•RUNE with the following properties:');
  });

  it('waits for ord while its block is missing, and says the outcome at the next look', () => {
    const { ord, show, tell } = setUp({ etching: { runeName: 'FRESH•RUNE', divisibility: 0 } } as never);
    const early = show('a');
    tell(early.fixture, 839999);
    expect(text(early.root, 'rune-etching-outcome')).toContain('ord decides whether the etching is valid once it has indexed this transaction.');
    ord.height = new Subject<number>();
    ord.etching = 'FRESH•RUNE';
    const later = show('b');
    tell(later.fixture, 840000);
    expect(text(later.root, 'rune-etching-outcome')).toBe('This runestone etched the Rune FRESH•RUNE with the following properties:');
  });

  it('a mint is judged by a mint count read after ord\'s height, not by the kept one', () => {
    const { ord, asked, show, tell } = setUp({ mint: { block: 840000n, tx: 65 } } as never);
    const { fixture, root } = show('a');
    expect(asked).toEqual(['height']);
    // The last mint under the cap went to someone else.
    ord.mints = 6;
    tell(fixture, 840000);
    expect(asked).toEqual(['height', 'fresh 840000:65']);
    expect(root.textContent).toContain('The rune has reached its cap since, so whether this mint was within it is unknown.');
  });
});
