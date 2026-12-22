import { BlockOverviewGraphComponent } from '@components/block-overview-graph/block-overview-graph.component';
import { MEMPOOL_VIEW_PREFERENCE } from '@components/_ordpool/mempool-3d/mempool-view-preference';
import { COINBASE_PLACEHOLDER_TXID } from '@components/_ordpool/block-layout/coinbase-placeholder';

// The 3D view on every block drawing: the graph hands the cube field the
// transactions its scene holds, in the scene's order, while 3D shows. The
// graph's WebGL drawing is not started here; only its 3D bookkeeping runs.


function graph(view: '3d' | 'classic', showFilters = true) {
  const store = new Map<string, string>();
  const g = Object.create(BlockOverviewGraphComponent.prototype) as BlockOverviewGraphComponent;
  Object.assign(g, {
    view,
    showFilters,
    webGlEnabled: true,
    ngZone: { runOutsideAngular: jest.fn() },
    blockLayoutService: { layout: 'block' },
    cubeTransactions: null,
    cubeHover: null,
    activeFilterFlags: null,
    filterMode: 'and',
    storageService: { getValue: (k: string) => store.get(k) ?? null, setValue: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    scene: {
      setLayout: jest.fn(),
      txs: {
        coinbase: { txid: 'coinbase', fee: 0, vsize: 200, value: 312_500_000, rate: 0, flags: '0', acc: false, time: 1 },
        a: { txid: 'a', fee: 500, vsize: 100, value: 1_000, rate: 5, flags: '2', acc: false, time: 2 },
      },
    },
  });
  const sync = () => (g as unknown as { syncCubes(): void }).syncCubes();
  return { g, store, sync };
}

describe('BlockOverviewGraphComponent 3D view', () => {
  it('gives the cube field the scene\'s transactions in the scene\'s order while 3D shows', () => {
    const { g, sync } = graph('3d');
    sync();
    expect(g.cubeTransactions?.map((t) => t.txid)).toEqual(['coinbase', 'a']);
    expect(g.cubeTransactions?.[1]).toEqual({ txid: 'a', fee: 500, vsize: 100, value: 1_000, rate: 5, flags: '2', acc: false, time: 2 });
  });

  it('gives the cube field nothing while the classic drawing shows', () => {
    const { g, sync } = graph('classic');
    sync();
    expect(g.cubeTransactions).toBeNull();
  });

  it('remembers a switch to classic and drops the cubes; back to 3D forgets the choice and fills them', () => {
    const { g, store, sync } = graph('3d');
    sync();
    g.chooseView('classic');
    expect(g.view).toBe('classic');
    expect(g.cubeTransactions).toBeNull();
    expect(store.get(MEMPOOL_VIEW_PREFERENCE.key)).toBe('classic');
    g.chooseView('3d');
    expect(store.has(MEMPOOL_VIEW_PREFERENCE.key)).toBe(false);
    expect(g.cubeTransactions?.length).toBe(2);
  });

  it('falls back to the classic drawing for this visit, without storing it', () => {
    const { g, store, sync } = graph('3d');
    sync();
    g.fallBackToClassic();
    expect(g.view).toBe('classic');
    expect(g.cubeTransactions).toBeNull();
    expect(store.size).toBe(0);
  });

  it('colours the cubes by the chips\' choice', () => {
    const { g } = graph('3d');
    (g as unknown as { activeFilterFlags: bigint }).activeFilterFlags = 6n;
    expect(g.cubeFilter).toEqual({ flags: 6n, mode: 'and' });
  });

  it('renders nothing in 2D while the cube field shows, and resumes with the current layout on classic', () => {
    const { g, sync } = graph('3d');
    sync();
    const zone = (g as unknown as { ngZone: { runOutsideAngular: jest.Mock } }).ngZone;
    g.start();
    expect(zone.runOutsideAngular).not.toHaveBeenCalled();
    g.chooseView('classic');
    expect(zone.runOutsideAngular).toHaveBeenCalled();
    expect((g.scene as unknown as { setLayout: jest.Mock }).setLayout).toHaveBeenCalledWith('block');
  });

  it('stays 2D where it offers no switch: the drawing nested in the mempool page\'s own 3D switch', () => {
    const { g, sync } = graph('3d', false);
    sync();
    expect(g.cubesShown).toBe(false);
    expect(g.cubeTransactions).toBeNull();
  });
});

describe('BlockOverviewGraphComponent coinbase placeholder', () => {
  it('opens no transaction for a click on the place kept for the coinbase, and opens a real one', () => {
    const g = Object.create(BlockOverviewGraphComponent.prototype) as BlockOverviewGraphComponent;
    let hit = { txid: COINBASE_PLACEHOLDER_TXID };
    const emitted: unknown[] = [];
    Object.assign(g, { scene: { getTxAt: () => hit }, txClickEvent: { emit: (e: unknown) => emitted.push(e) } });
    g.onTxClick(1, 1);
    expect(emitted).toEqual([]);
    hit = { txid: 'ab'.repeat(32) };
    g.onTxClick(1, 1);
    expect(emitted).toEqual([{ tx: hit, keyModifier: false }]);
  });
});
