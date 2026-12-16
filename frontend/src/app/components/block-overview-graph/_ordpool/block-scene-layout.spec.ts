import BlockScene from '@components/block-overview-graph/block-scene';
import { FastVertexArray } from '@components/block-overview-graph/fast-vertex-array';
import TxSprite from '@components/block-overview-graph/tx-sprite';
import { ThemeService } from '@app/services/theme.service';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { layOutBlock, vbytesPerUnit } from '@components/_ordpool/block-layout/block-layout';

// The 2D drawing places its squares with the shared layout core, in
// reading direction, whatever orientation a page asks for.

const tx = (txid: string, fee: number, vsize: number, value = 0): TransactionStripped => ({ txid, fee, vsize, value });

/** A scene one pixel per grid unit: 86 units on a 86 px canvas. */
function scene(orientation = 'left', flip = true): BlockScene {
  return new BlockScene({
    width: 86, height: 86, resolution: 86, blockLimit: 1_000_000, animationDuration: 0, animationOffset: 0,
    orientation, flip, vertexArray: new FastVertexArray(512, TxSprite.dataSize),
    theme: { theme: 'default' } as ThemeService, highlighting: false, colorFunction: null,
  });
}

const opts = { unitVbytes: vbytesPerUnit(1_000_000, 86), gridWidth: 86 };
const grid = (s: BlockScene, id: string) => {
  const p = s.txs[id].gridPosition;
  return p ? { x: p.x, y: p.y, size: p.s } : null;
};

describe('BlockScene layout', () => {
  const txs = [tx('coinbase', 0, 200, 312_500_000), tx('cheap', 200, 200, 1_000), tx('dear', 20_000, 200, 50_000_000)];

  it('places a block in block order, as the shared core does', () => {
    const s = scene();
    s.setup(txs, true);
    const core = layOutBlock(txs, 'block', opts);
    for (const t of txs) expect(grid(s, t.txid)).toEqual(core.slots.get(t.txid));
    expect(grid(s, 'coinbase')).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('reads like a page on every page: the first square top left', () => {
    for (const [orientation, flip] of [['left', true], ['top', false], ['right', false]] as const) {
      const s = scene(orientation, flip);
      s.setup(txs);
      const first = s.txs['coinbase'].screenPosition;
      const second = s.txs['cheap'].screenPosition;
      // Screen y runs up: the top row is at the canvas's high end.
      expect(first && first.x).toBeLessThan(2);
      expect(first && first.y).toBeGreaterThan(80);
      expect(second && first && second.x > first.x && second.y === first.y).toBe(true);
    }
  });

  it('moves every square when the reader changes the layout', () => {
    const s = scene();
    s.setup(txs);
    s.setLayout('fee');
    // the coinbase keeps its place, the rest follows by fee rate
    expect(grid(s, 'coinbase')).toEqual({ x: 0, y: 0, size: 1 });
    expect(grid(s, 'dear')).toEqual({ x: 1, y: 0, size: 1 });
    s.setLayout('bitmap');
    const core = layOutBlock(txs, 'bitmap', opts);
    const k = 86 / Math.max(core.width, core.height);
    const coinbase = core.slots.get('coinbase');
    expect(grid(s, 'coinbase')).toEqual(coinbase ? { x: 0, y: 0, size: coinbase.size * k } : null);
  });

  it('places an update the same way, new transactions after the ones there', () => {
    const s = scene();
    s.setup(txs);
    s.update([tx('late', 90_000, 200)], ['cheap'], []);
    const now = [txs[0], txs[2], tx('late', 90_000, 200)];
    const core = layOutBlock(now, 'block', opts);
    for (const t of now) expect(grid(s, t.txid)).toEqual(core.slots.get(t.txid));
  });

  it('places a projected block in the template order it is given, new transactions included', () => {
    const s = scene();
    s.setup(txs);
    s.setOrderHint(['late', 'dear', 'coinbase', 'cheap']);
    s.update([tx('late', 90_000, 200)], [], []);
    const now = [tx('late', 90_000, 200), txs[2], txs[0], txs[1]];
    const core = layOutBlock(now, 'block', opts);
    for (const t of now) expect(grid(s, t.txid)).toEqual(core.slots.get(t.txid));
    expect(grid(s, 'late')).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('forgets the template order when a new set arrives with its own', () => {
    const s = scene();
    s.setOrderHint(['dear', 'cheap', 'coinbase']);
    s.setup(txs);
    expect(grid(s, 'coinbase')).toEqual({ x: 0, y: 0, size: 1 });
    s.setOrderHint(['dear', 'cheap', 'coinbase']);
    s.replace(txs, 'left');
    expect(grid(s, 'coinbase')).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('keeps the order a replacing block brings', () => {
    const s = scene();
    s.setup(txs);
    s.replace([txs[2], txs[0]], 'left');
    expect(Object.keys(s.txs)).toEqual(['dear', 'coinbase']);
    expect(grid(s, 'dear')).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('finds the square under a point given from the top left', () => {
    const s = scene();
    s.setup(txs);
    const at = (x: number, y: number) => {
      const hit = s.getTxAt({ x, y });
      return hit ? hit.txid : null;
    };
    expect(at(0.5, 0.5)).toBe('coinbase');
    expect(at(1.5, 0.5)).toBe('cheap');
    expect(at(40, 40)).toBeNull();
  });
});
