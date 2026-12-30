// The fetcher transitively imports ordpool-sdk's dist, which jest can't
// transform; mock the module so importing the component never loads it. The
// placement path under test never calls the fetcher.
jest.mock('@app/services/ordinals/digital-artifacts-fetcher.service', () => ({
  DigitalArtifactsFetcherService: class {
    fetchArtifacts() {
      return { pipe: () => ({}) };
    }
  },
}));

import { ChangeDetectorRef, NgZone, NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Observable, of, throwError } from 'rxjs';

import type { Price } from '../../services/price.service';
import { DigitalArtifactsFetcherService } from '@app/services/ordinals/digital-artifacts-fetcher.service';
import { BlockOverviewTooltipComponent } from './block-overview-tooltip.component';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { VbytesPipe } from '@app/shared/pipes/bytes-pipe/vbytes.pipe';
import { WuBytesPipe } from '@app/shared/pipes/bytes-pipe/wubytes.pipe';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import { coinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';

/**
 * The tooltip reaches its final height AFTER placement: the Digital Artifacts
 * inscription preview loads asynchronously and grows the tooltip downward. The
 * regression these tests pin: when that growth means the tooltip no longer fits
 * below a low cursor, re-placement must FLIP it above the cursor (where there is
 * room) instead of leaving it running off the bottom of the viewport.
 */
describe('BlockOverviewTooltipComponent placement', () => {
  let component: BlockOverviewTooltipComponent;
  let cdMock: { markForCheck: jest.Mock };

  /** A fake tooltip element whose natural content height (scrollHeight) we control. */
  function fakeTooltipEl(scrollHeight: number, width = 300) {
    return {
      nativeElement: {
        scrollHeight,
        getBoundingClientRect: () => ({ width, height: scrollHeight }),
      },
    } as any;
  }

  function setViewport(width: number, height: number): void {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: DigitalArtifactsFetcherService, useValue: { fetchArtifacts: () => ({ pipe: () => ({}) }) } },
        { provide: StateService, useValue: { network: '' } },
      ],
    });

    // cd + zone are passed straight to the constructor as plain mocks; only the
    // field-level inject(DigitalArtifactsFetcherService) needs the injector
    // context (overriding NgZone/ChangeDetectorRef as providers would break
    // zone.js' test setup).
    cdMock = { markForCheck: jest.fn() };
    const zoneMock = { run: (fn: () => void) => fn() } as unknown as NgZone;
    component = TestBed.runInInjectionContext(
      () => new BlockOverviewTooltipComponent(cdMock as unknown as ChangeDetectorRef, zoneMock),
    );
  });

  it('places a short tooltip below the cursor, then flips it above once it grows', () => {
    // Viewport 1200x800, cursor low (y=600): room below is small (190), room
    // above is large (590).
    setViewport(1200, 800);
    (component as any).lastCursor = { x: 100, y: 600 };

    // Short content (150 px) fits below the cursor -> placed south.
    component.tooltipElement = fakeTooltipEl(150);
    (component as any).placeAgainstCursor();
    expect(component.tooltipPosition.y).toBe(610); // cursor.y + GAP

    // The inscription preview loads and the tooltip grows to 500 px, which no
    // longer fits below. Re-placement must flip it ABOVE the cursor.
    component.tooltipElement = fakeTooltipEl(500);
    (component as any).placeAgainstCursor();
    expect(component.tooltipPosition.y).toBe(90); // cursor.y - height - GAP = 600 - 500 - 10
    expect(component.tooltipPosition.y).toBeLessThan(600); // above the cursor
  });

  it('uses the natural scrollHeight (not the clamped box height) for the flip decision', () => {
    setViewport(1200, 800);
    (component as any).lastCursor = { x: 100, y: 600 };
    // getBoundingClientRect reports a clamped height (190, as if max-height were
    // applied), but scrollHeight reveals the real 500 px of content. The flip
    // must follow the natural height, or a clamped tooltip would never flip.
    component.tooltipElement = {
      nativeElement: {
        scrollHeight: 500,
        getBoundingClientRect: () => ({ width: 300, height: 190 }),
      },
    } as any;
    (component as any).placeAgainstCursor();
    expect(component.tooltipPosition.y).toBe(90); // flipped above, using scrollHeight
  });

  it('does not re-place when the recomputed position is unchanged (no ResizeObserver loop)', () => {
    setViewport(1200, 800);
    (component as any).lastCursor = { x: 100, y: 100 };
    component.tooltipElement = fakeTooltipEl(150);
    (component as any).placeAgainstCursor();
    cdMock.markForCheck.mockClear();
    // Same size, same cursor -> nothing changes -> no write, no change detection.
    (component as any).placeAgainstCursor();
    expect(cdMock.markForCheck).not.toHaveBeenCalled();
  });
});

describe('BlockOverviewTooltipComponent coinbase placeholder', () => {
  function create() {
    TestBed.configureTestingModule({ providers: [{ provide: DigitalArtifactsFetcherService, useValue: { fetchArtifacts: () => ({ pipe: () => ({}) }) } }, { provide: StateService, useValue: { network: '' } }] });
    const cd = { markForCheck: jest.fn() };
    const zone = { run: (fn: () => void) => fn() } as unknown as NgZone;
    return TestBed.runInInjectionContext(() => new BlockOverviewTooltipComponent(cd as unknown as ChangeDetectorRef, zone));
  }

  it('shows the note for the place kept for the coinbase, without reading the placeholder as a transaction', () => {
    const tooltip = create();
    tooltip.tx = coinbasePlaceholder(345, 980_410, 1_000_000);
    expect(() => tooltip.ngOnChanges({ tx: { currentValue: tooltip.tx } })).not.toThrow();
    expect(tooltip.coinbasePlaceholder).toBe(true);
    expect(tooltip.txid).toBe('');
  });

  it('reads a real transaction as before', () => {
    const tooltip = create();
    tooltip.tx = { txid: 'ab'.repeat(32), fee: 500, vsize: 100, value: 1_000, rate: 5, flags: '0' };
    tooltip.ngOnChanges({ tx: { currentValue: tooltip.tx } });
    expect(tooltip.coinbasePlaceholder).toBe(false);
    expect(tooltip.txid).toBe('ab'.repeat(32));
  });
});

describe('BlockOverviewTooltipComponent tags by block (flag windows)', () => {
  const F = OrdpoolTransactionFlags;

  function tagsAt(blockHeight: number | null, network = '') {
    TestBed.configureTestingModule({ providers: [
      { provide: DigitalArtifactsFetcherService, useValue: { fetchArtifacts: () => ({ pipe: () => ({}) }) } },
      { provide: StateService, useValue: { network } },
    ] });
    const tooltip = TestBed.runInInjectionContext(() => new BlockOverviewTooltipComponent({ markForCheck: jest.fn() } as unknown as ChangeDetectorRef, { run: (fn: () => void) => fn() } as unknown as NgZone));
    tooltip.blockHeight = blockHeight;
    tooltip.tx = { txid: 'ab'.repeat(32), fee: 500, vsize: 100, value: 1_000, rate: 5, flags: (F.ordpool_rune | F.ordpool_labitbu | F.ordpool_ots).toString() };
    tooltip.ngOnChanges({ tx: { currentValue: tooltip.tx } });
    return { keys: tooltip.filters.map((f) => f.key).filter((k) => k === 'ordpool_rune' || k === 'ordpool_labitbu'), ots: tooltip.isOtsCommit };
  }

  it.each([
    [426_993, [], false],
    [839_999, [], true],
    [840_000, ['ordpool_rune'], true],
    [908_100, ['ordpool_rune', 'ordpool_labitbu'], true],
    [908_197, ['ordpool_rune'], true],
    [null, ['ordpool_rune'], true],
  ])('names in block %s only what could exist there', (height, keys, ots) => {
    const shown = tagsAt(height);
    expect([...shown.keys].sort()).toEqual([...keys].sort());
    expect(shown.ots).toBe(ots);
  });

  it.each(['testnet', 'testnet4', 'signet', 'regtest'])('names every tag at any height on %s', (network) => {
    expect(tagsAt(150, network)).toEqual({ keys: expect.arrayContaining(['ordpool_rune', 'ordpool_labitbu']), ots: true });
  });
});

describe('BlockOverviewTooltipComponent docked in the walk\'s panel', () => {
  const RUNE = OrdpoolTransactionFlags.ordpool_rune.toString();
  const txOf = (id: string) => ({ txid: id.repeat(32), fee: 500, vsize: 100, value: 1_000, rate: 5, flags: RUNE });

  function create(docked: boolean, answer: (txid: string) => Observable<unknown> = (txid) => of([{ uniqueId: txid }])) {
    const asked: string[] = [];
    TestBed.configureTestingModule({ providers: [
      { provide: DigitalArtifactsFetcherService, useValue: { fetchArtifacts: (txid: string) => { asked.push(txid); return answer(txid); } } },
      { provide: StateService, useValue: { network: '' } },
    ] });
    const tooltip = TestBed.runInInjectionContext(() => new BlockOverviewTooltipComponent({ markForCheck: jest.fn() } as unknown as ChangeDetectorRef, { run: (fn: () => void) => fn() } as unknown as NgZone));
    tooltip.docked = docked;
    const show = (id: string) => {
      tooltip.tx = txOf(id);
      tooltip.ngOnChanges({ tx: { currentValue: tooltip.tx } });
      return tooltip.digitalArtifacts$;
    };
    return { asked, show };
  }

  afterEach(() => jest.useRealTimers());

  it('loads only the transaction that stays in front, and shows nothing of the one before', () => {
    jest.useFakeTimers();
    const { asked, show } = create(true);
    const passing: unknown[] = [];
    const sub = show('aa').subscribe((a) => passing.push(a));
    jest.advanceTimersByTime(100);
    // The template's async pipe lets go of the old answer when the next cube comes.
    sub.unsubscribe();
    const staying: unknown[] = [];
    show('bb').subscribe((a) => staying.push(a));
    expect(staying).toEqual([undefined]);
    jest.advanceTimersByTime(250);
    expect(passing).toEqual([undefined]);
    expect(staying).toEqual([undefined, [{ uniqueId: 'bb'.repeat(32) }]]);
    expect(asked).toEqual(['bb'.repeat(32)]);
  });

  it('a transaction that cannot be loaded ends in the error the template shows (null), not in a loader', () => {
    jest.useFakeTimers();
    const { show } = create(true, () => throwError(() => new Error('down')));
    const seen: unknown[] = [];
    show('aa').subscribe((a) => seen.push(a));
    jest.advanceTimersByTime(250);
    expect(seen).toEqual([undefined, null]);
  });

  it('under the pointer it loads at once', () => {
    const { asked, show } = create(false);
    show('aa');
    expect(asked).toEqual(['aa'.repeat(32)]);
  });
});

/** Rendered, because the unit stands in the template: the box beside the cursor in 2D and 3D, and the walk's panel. */
describe('BlockOverviewTooltipComponent amount and fee', () => {
  function shown(mode: 'btc' | 'sats' | 'fiat', value: number, fee: number, { usd = null, blockConversion }: { usd?: number | null; blockConversion?: Price } = {}) {
    const viewAmountMode$ = new BehaviorSubject(mode);
    const conversions$ = new BehaviorSubject(usd === null ? null : { time: Math.floor(Date.now() / 1000), USD: usd });
    TestBed.configureTestingModule({
      declarations: [BlockOverviewTooltipComponent, RelativeUrlPipe, ShortenStringPipe, VbytesPipe, WuBytesPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        { provide: DigitalArtifactsFetcherService, useValue: { fetchArtifacts: () => of([]) } },
        { provide: StateService, useValue: { network: '', env: { ROOT_NETWORK: '', BASE_MODULE: 'ordpool' }, viewAmountMode$, conversions$, fiatCurrency$: of('USD') } },
      ],
    });
    const fixture = TestBed.createComponent(BlockOverviewTooltipComponent);
    fixture.componentRef.setInput('tx', { txid: 'ab'.repeat(32), fee, vsize: 100, value, rate: fee / 100, flags: '0' });
    fixture.componentRef.setInput('blockConversion', blockConversion);
    const read = () => {
      fixture.detectChanges();
      return ['tooltip-amount', 'tooltip-fee'].map((id) => (fixture.nativeElement.querySelector(`[data-testid="${id}"]`).textContent as string).trim());
    };
    return { read, viewAmountMode$ };
  }

  const SMALL = '999\u00a0999\u00a0sats';
  const LARGE = '0.01000000\u00a0BTC';

  it.each(['btc', 'fiat'] as const)('stand in sats below 0.01 BTC and in BTC from there on, with the reader\'s choice at %s', (mode) => {
    expect(shown(mode, 999_999, 1_000_000).read()).toEqual([SMALL, LARGE]);
    TestBed.resetTestingModule();
    expect(shown(mode, 1_000_000, 999_999).read()).toEqual([LARGE, SMALL]);
  });

  it('stand in sats at any size for a reader who picked sats, and follow the choice while open', () => {
    const { read, viewAmountMode$ } = shown('sats', 41_400_000_000, 1_000_000);
    expect(read()).toEqual(['41\u00a0400\u00a0000\u00a0000\u00a0sats', '1\u00a0000\u00a0000\u00a0sats']);
    viewAmountMode$.next('btc');
    expect(read()).toEqual(['414.00000000\u00a0BTC', LARGE]);
  });

  it('show nothing for a number that is no amount, instead of stopping the page', () => {
    expect(shown('btc', 0.5, 546).read()).toEqual(['', '546\u00a0sats']);
  });

  it('carry their value in dollars in parentheses, whichever unit is chosen', () => {
    for (const mode of ['btc', 'fiat'] as const) {
      expect(shown(mode, 999_999, 1_000_000, { usd: 100_000 }).read()).toEqual([`${SMALL} ($1,000.00)`, `${LARGE} ($1,000.00)`]);
      TestBed.resetTestingModule();
    }
    expect(shown('sats', 1_000_000, 546, { usd: 100_000 }).read()).toEqual(['1\u00a0000\u00a0000\u00a0sats ($1,000.00)', '546\u00a0sats ($0.55)']);
  });

  it('take the price the block had where the page brings one, not the live rate', () => {
    const blockConversion = { price: { USD: 50_000 }, exchangeRates: {} } as unknown as Price;
    expect(shown('btc', 1_000_000, 546, { usd: 100_000, blockConversion }).read()).toEqual([`${LARGE} ($500.00)`, '546\u00a0sats ($0.27)']);
  });
});
