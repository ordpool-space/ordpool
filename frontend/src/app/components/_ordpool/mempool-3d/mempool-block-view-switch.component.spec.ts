import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Subject } from 'rxjs';

// The real components pull in three.js and the 2D WebGL drawing; the switch
// is tested with both replaced by NO_ERRORS_SCHEMA placeholders.
jest.mock('./mempool-3d.component', () => ({ Mempool3dComponent: class {} }));

import { defaultEnv, StateService } from '@app/services/state.service';
import { WebsocketService } from '@app/services/websocket.service';
import { StorageService } from '@app/services/storage.service';
import { Router } from '@angular/router';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { MempoolBlockViewSwitchComponent } from './mempool-block-view-switch.component';
import * as preference from './mempool-view-preference';
import { SegmentedSwitchComponent } from '@components/_ordpool/segmented-switch/segmented-switch.component';

const KEY = preference.MEMPOOL_VIEW_PREFERENCE.key;
/** StorageService over the test's localStorage, without its upstream defaults. */
const localStore = {
  getValue: (k: string) => localStorage.getItem(k),
  setValue: (k: string, v: string) => localStorage.setItem(k, v),
  removeItem: (k: string) => localStorage.removeItem(k),
};

const tx = (txid: string): TransactionStripped => ({ txid, fee: 100, vsize: 100, value: 0 });

function render(opts: { webgl2: boolean; stored?: string; tracked?: boolean; state?: { block: number; transactions: Record<string, TransactionStripped> } | null }) {
  jest.spyOn(preference, 'detectWebGL2').mockReturnValue(opts.webgl2);
  localStorage.clear();
  if (opts.stored) localStorage.setItem(KEY, opts.stored);
  const live$ = new Subject<{ block: number; transactions: Record<string, TransactionStripped> }>();
  const router = { navigate: jest.fn() };
  const websocket = { startTrackMempoolBlock: jest.fn(() => !opts.tracked), stopTrackMempoolBlock: jest.fn() };
  TestBed.configureTestingModule({
    declarations: [MempoolBlockViewSwitchComponent],
    imports: [SegmentedSwitchComponent],
    providers: [
      { provide: StateService, useValue: { env: { ...defaultEnv }, network: '', isBrowser: true, blockVSize: 1_000_000, liveMempoolBlockTransactions$: live$, mempoolBlockState: opts.state ?? null } },
      { provide: WebsocketService, useValue: websocket },
      { provide: Router, useValue: router },
      { provide: StorageService, useValue: localStore },
    ],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(MempoolBlockViewSwitchComponent);
  fixture.componentRef.setInput('index', 0);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const shows = () => (root.querySelector('app-mempool-3d') ? '3d' : root.querySelector('app-mempool-block-overview') ? 'classic' : 'none');
  return { fixture, root, live$, websocket, router, shows, cmp: fixture.componentInstance };
}

afterEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
});

describe('MempoolBlockViewSwitchComponent', () => {
  it('starts in 3D where WebGL2 is there, and tracks the projected block for it', () => {
    const { shows, websocket } = render({ webgl2: true });
    expect(shows()).toBe('3d');
    expect(websocket.startTrackMempoolBlock).toHaveBeenCalledWith(0);
  });

  it('starts classic without WebGL2, and disables the 3D button', () => {
    const { shows, root } = render({ webgl2: false });
    expect(shows()).toBe('classic');
    expect((root.querySelector('[data-testid="mempool-view-3d"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the reader\'s stored choice of the classic drawing', () => {
    expect(render({ webgl2: true, stored: 'classic' }).shows()).toBe('classic');
  });

  it('hands the projected block\'s transactions to the field, and ignores other blocks', () => {
    const { live$, cmp } = render({ webgl2: true });
    live$.next({ block: 1, transactions: { a: tx('a') } });
    expect(cmp.transactions).toBeNull();
    live$.next({ block: 0, transactions: { a: tx('a'), b: tx('b') } });
    expect(cmp.transactions?.map((t) => t.txid)).toEqual(['a', 'b']);
  });

  it('takes the last state when the block is tracked already', () => {
    const { cmp } = render({ webgl2: true, tracked: true, state: { block: 0, transactions: { c: tx('c') } } });
    expect(cmp.transactions?.map((t) => t.txid)).toEqual(['c']);
  });

  it('remembers a switch to classic under its key', () => {
    const { fixture, root, shows } = render({ webgl2: true });
    (root.querySelector('[data-testid="mempool-view-classic"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(shows()).toBe('classic');
    expect(localStorage.getItem('ordpool-block-view-preference')).toBe('classic');
  });

  it('forgets the choice when the reader goes back to 3D, and asks for the block again once the classic view is gone', fakeAsync(() => {
    const { fixture, root, shows, websocket } = render({ webgl2: true, stored: 'classic' });
    websocket.startTrackMempoolBlock.mockClear();
    (root.querySelector('[data-testid="mempool-view-3d"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(shows()).toBe('3d');
    expect(localStorage.getItem(KEY)).toBeNull();
    // The classic view's teardown schedules the end of the tracking; asking
    // again after it is what keeps the block coming.
    expect(websocket.startTrackMempoolBlock).not.toHaveBeenCalled();
    tick();
    expect(websocket.startTrackMempoolBlock).toHaveBeenCalledWith(0);
  }));

  it('falls back to the classic drawing when 3D cannot run, without storing it as the reader\'s choice', () => {
    const { fixture, shows, cmp } = render({ webgl2: true });
    cmp.fallBack();
    fixture.detectChanges();
    expect(shows()).toBe('classic');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('shows the filter chips once a transaction carries a flag, above either view', () => {
    const { fixture, root, live$ } = render({ webgl2: true });
    fixture.componentRef.setInput('showFilters', true);
    live$.next({ block: 0, transactions: { a: tx('a') } });
    fixture.detectChanges();
    expect(root.querySelector('app-block-filters')).toBeNull();
    live$.next({ block: 0, transactions: { a: { ...tx('a'), flags: '4' } } });
    fixture.detectChanges();
    expect(root.querySelector('app-block-filters')).not.toBeNull();
  });

  it('applies the chips to both views, and none while nothing carries a flag', async () => {
    const { live$, cmp } = render({ webgl2: true });
    cmp.onFilterChanged({ mode: 'and', filters: ['ordpool_inscription'], gradient: 'fee' });
    await Promise.resolve();
    expect(cmp.activeFilter).toEqual({ flags: 0n, mode: 'or' });
    live$.next({ block: 0, transactions: { a: { ...tx('a'), flags: '4' } } });
    expect(cmp.activeFilter.mode).toBe('and');
    expect(cmp.activeFilter.flags).toBeGreaterThan(0n);
  });

  it('opens a clicked transaction, in a new tab with a modifier key', () => {
    const { cmp, router } = render({ webgl2: true });
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    cmp.openTx({ tx: tx('ab'), keyModifier: false });
    expect(router.navigate).toHaveBeenCalledWith([expect.stringMatching(/\/tx\/ab$/)]);
    cmp.openTx({ tx: tx('cd'), keyModifier: true });
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/tx\/cd$/), '_blank');
  });

  it('stops tracking when it goes', () => {
    const { fixture, websocket } = render({ webgl2: true });
    fixture.destroy();
    expect(websocket.stopTrackMempoolBlock).toHaveBeenCalled();
  });
});
