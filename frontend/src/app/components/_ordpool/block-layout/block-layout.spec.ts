import { MondrianLayout, renderBitmapSvg, txSatsToSizes } from 'ordpool-parser';
import { BlockLayout } from '@components/block-overview-graph/block-scene';
import TxView from '@components/block-overview-graph/tx-view';
import { TransactionStripped } from '@interfaces/node-api.interface';
import {
  layOutBlock, BLOCK_LAYOUTS, DEFAULT_BLOCK_LAYOUT, effectiveFeeRate, isBlockLayoutKind,
  gridScale, orderTransactions, rowSquareSize, vbytesPerUnit,
} from './block-layout';

type BitmapFixture = { height: number; hash: string; sizes: number[] };
type BlockValues = Record<'500000' | '800000', { hash: string; values: number[] }>;
// Output values per transaction in block order, captured from our block summaries.
const blockValues: BlockValues = require('./block-values.fixture.json');
// The bitmap viewer's approved square sizes for the same blocks.
const bitmap500000: BitmapFixture = require('../../../../../e2e/bitmap/fixtures/bitmap-500000.json');
const bitmap800000: BitmapFixture = require('../../../../../e2e/bitmap/fixtures/bitmap-800000.json');

// A projected block with many gaps in block order: [vsize, fee, effective rate] per transaction.
const projected: { source: string; txs: [number, number, number][] } = require('./projected-block.fixture.json');

const tx = (txid: string, fee: number, vsize: number, extra: Partial<TransactionStripped> = {}): TransactionStripped =>
  ({ txid, fee, vsize, value: 0, ...extra });

/** One vbyte per unit: a square's edge is round(sqrt(1.1 * vsize)). */
const unit = { unitVbytes: 1, gridWidth: 4 };

describe('layout names', () => {
  it('has block order as the default and knows exactly three layouts', () => {
    expect(DEFAULT_BLOCK_LAYOUT).toBe('block');
    expect(BLOCK_LAYOUTS).toEqual(['block', 'fee', 'bitmap']);
    expect(['block', 'fee', 'bitmap'].every(isBlockLayoutKind)).toBe(true);
    expect([undefined, null, '', 'mondrian', 'Block', 1].some(isBlockLayoutKind)).toBe(false);
  });
});

describe('square sizes', () => {
  it('uses the 2D drawing\'s scale', () => {
    expect(vbytesPerUnit(1_000_000, 86)).toBeCloseTo(1_000_000 / Math.pow(86 / 1.02, 2), 9);
  });

  it('gives a square an area that follows its vsize, one unit at least, the grid width at most', () => {
    expect(rowSquareSize(10, 100, 86)).toBe(1);
    expect(rowSquareSize(400, 100, 86)).toBe(2); // sqrt(4.4) rounds to 2
    expect(rowSquareSize(10_000, 100, 86)).toBe(10); // sqrt(110) rounds to 10
    expect(rowSquareSize(10_000, 100, 4)).toBe(4);
  });
});

describe('orderTransactions', () => {
  const txs = [
    tx('c', 100, 100),                 // 1 sat/vB
    tx('a', 5_000, 1_000),             // 5 sat/vB
    tx('b', 2_000, 200, { rate: 50 }), // effective 50 sat/vB (a CPFP child)
    tx('d', 100, 100),                 // 1 sat/vB, ties with c
  ];

  it('keeps block order for block and bitmap', () => {
    expect(orderTransactions(txs, 'block').map((t) => t.txid)).toEqual(['c', 'a', 'b', 'd']);
    expect(orderTransactions(txs, 'bitmap').map((t) => t.txid)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('sorts by effective fee rate for fee, keeping block order for ties', () => {
    expect(orderTransactions(txs, 'fee').map((t) => t.txid)).toEqual(['b', 'a', 'c', 'd']);
    expect(orderTransactions([txs[3], txs[0]], 'fee').map((t) => t.txid)).toEqual(['d', 'c']);
  });

  it('keeps a coinbase first by fee rate too: a first transaction without a fee', () => {
    const mined = [tx('cb', 0, 200), tx('low', 100, 100), tx('high', 900, 100)];
    expect(orderTransactions(mined, 'fee').map((t) => t.txid)).toEqual(['cb', 'high', 'low']);
    // a fee-less transaction further back is no coinbase and sorts by its rate
    const later = [tx('low', 100, 100), tx('free', 0, 100), tx('high', 900, 100)];
    expect(orderTransactions(later, 'fee').map((t) => t.txid)).toEqual(['high', 'low', 'free']);
  });

  it('reads the effective rate as the 2D drawing does', () => {
    expect(effectiveFeeRate(txs[2])).toBe(50);
    expect(effectiveFeeRate(txs[1])).toBe(5);
    expect(effectiveFeeRate({ ...txs[1], rate: 0 })).toBe(5);
  });

  it('does not reorder the input', () => {
    orderTransactions(txs, 'fee');
    expect(txs.map((t) => t.txid)).toEqual(['c', 'a', 'b', 'd']);
  });
});

describe('rows packing', () => {
  it('reads like a page: left to right, then the next row below', () => {
    const txs = ['t0', 't1', 't2', 't3', 't4'].map((id) => tx(id, 1, 1)); // edge 1 each
    const block = layOutBlock(txs, 'block', unit);
    expect(txs.map((t) => block.slots.get(t.txid))).toEqual([
      { x: 0, y: 0, size: 1 }, { x: 1, y: 0, size: 1 }, { x: 2, y: 0, size: 1 }, { x: 3, y: 0, size: 1 },
      { x: 0, y: 1, size: 1 },
    ]);
    expect(block.order).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect({ width: block.width, height: block.height, maxSize: block.maxSize }).toEqual({ width: 4, height: 2, maxSize: 1 });
  });

  it('lets a later small square fill the gap an earlier large one left', () => {
    // big: edge 3 (sqrt(1.1 * 8) rounds to 3); then a 2 wide square does not fit beside it,
    // a 1 wide one does.
    const txs = [tx('big', 1, 8), tx('mid', 1, 4), tx('small', 1, 1)];
    const block = layOutBlock(txs, 'block', unit);
    expect(block.slots.get('big')).toEqual({ x: 0, y: 0, size: 3 });
    expect(block.slots.get('mid')).toEqual({ x: 0, y: 3, size: 2 });
    expect(block.slots.get('small')).toEqual({ x: 3, y: 0, size: 1 });
  });

  it('places exactly as the 2D drawing\'s BlockLayout does', () => {
    const txs = Array.from({ length: 60 }, (_, i) => tx(`t${i}`, (i * 37) % 11 + 1, ((i * 53) % 29) * 40 + 1));
    const opts = { unitVbytes: 50, gridWidth: 12 };
    const block = layOutBlock(txs, 'fee', opts);
    // at the width the packing chose (wider than 12 when 12 gives no square)
    const reference = new BlockLayout({ width: block.width, height: block.width });
    for (const t of orderTransactions(txs, 'fee')) {
      const size = rowSquareSize(t.vsize, 50, 12);
      const p = reference.insert({ txid: t.txid, feerate: effectiveFeeRate(t), applyGridPosition: () => undefined } as unknown as TxView, size);
      expect(block.slots.get(t.txid)).toEqual({ x: p.x, y: p.y, size: p.s });
    }
  });

  it('places by block order or by fee rate as chosen', () => {
    const txs = [tx('cheap', 1, 1), tx('dear', 100, 1)];
    expect(layOutBlock(txs, 'block', unit).slots.get('cheap')).toEqual({ x: 0, y: 0, size: 1 });
    expect(layOutBlock(txs, 'fee', unit).slots.get('dear')).toEqual({ x: 0, y: 0, size: 1 });
  });
});

describe('bitmap', () => {
  const fixtures = [
    { height: 500000, sizes: bitmap500000.sizes, values: blockValues['500000'].values },
    { height: 800000, sizes: bitmap800000.sizes, values: blockValues['800000'].values },
  ];

  for (const f of fixtures) {
    it(`draws block ${f.height} exactly as its bitmap`, () => {
      // The block summary's output values give the bitmap viewer's square sizes...
      expect(txSatsToSizes(f.values)).toEqual(f.sizes);

      const txs = f.values.map((value, i) => tx(`tx${i}`, 0, 100, { value }));
      const block = layOutBlock(txs, 'bitmap', { unitVbytes: 1, gridWidth: 86 });

      // ...and every square stands where MondrianLayout puts it.
      const mondrian = new MondrianLayout(f.sizes);
      txs.forEach((t, i) => {
        expect(block.slots.get(t.txid)).toEqual({ x: mondrian.slots[i].position.x, y: mondrian.slots[i].position.y, size: mondrian.slots[i].size });
      });
      expect({ width: block.width, height: block.height }).toEqual(mondrian.getSize());

      // The bitmap SVG draws the same squares, in the same order.
      const svg = renderBitmapSvg(f.sizes);
      const corners = [...svg.matchAll(/M(\d+(?:\.\d+)?) (\d+(?:\.\d+)?)H/g)].map((m) => [Number(m[1]), Number(m[2])]);
      expect(corners).toEqual(block.order.map((id) => {
        const s = block.slots.get(id);
        return s ? [s.x, s.y] : null;
      }));
    });
  }

  it('keeps block order whatever the fee rates, and reads from the top left', () => {
    const txs = [tx('coinbase', 0, 100, { value: 312_500_000 }), tx('dear', 9_000, 100, { value: 1_000 })];
    const block = layOutBlock(txs, 'bitmap', unit);
    expect(block.order).toEqual(['coinbase', 'dear']);
    expect(block.slots.get('coinbase')).toEqual({ x: 0, y: 0, size: 4 }); // ceil(log10(312500000)) - 5
  });
});

describe('fitting the square grid', () => {
  const grid = { unitVbytes: vbytesPerUnit(1_000_000, 86), gridWidth: 86 };
  const txs = projected.txs.map(([vsize, fee, rate], i) => tx(`t${i}`, fee, vsize, { rate }));
  const lowestEdge = (layout: 'block' | 'fee') => {
    const block = layOutBlock(txs, layout, grid);
    const k = gridScale(block, 86);
    return Math.max(...[...block.slots.values()].map((s) => (s.y + s.size) * k));
  };

  it('shrinks a block whose rows outgrow the grid until its last row is the grid\'s last', () => {
    // In block order this block's gaps need more rows than the grid has.
    expect(layOutBlock(txs, 'block', grid).height).toBeGreaterThan(86);
    expect(lowestEdge('block')).toBeCloseTo(86, 9);
    expect(lowestEdge('fee')).toBeCloseTo(86, 9);
  });

  it('packs the rows wider when a large square comes last, so the block stays a square', () => {
    // 80 one-unit squares fill eight rows of ten, then an edge-5 square
    // (vsize 23: round(sqrt(25.3)) = 5) finds every row full.
    const late = [...Array.from({ length: 80 }, (_, i) => tx(`s${i}`, 1, 1)), tx('big', 1, 23)];
    const block = layOutBlock(late, 'block', { unitVbytes: 1, gridWidth: 10 });
    const k = gridScale(block, 10);
    const right = (ids: string[]) => Math.max(...ids.map((id) => { const s = block.slots.get(id); return s ? (s.x + s.size) * k : 0; }));
    const bottom = Math.max(...[...block.slots.values()].map((s) => (s.y + s.size) * k));
    // At width 10 the block is 13 rows deep; at width 11 it is 12 deep, at 12 it is 12.
    expect(block.width).toBe(11);
    expect(block.height).toBe(12);
    // the small squares span the grid's full width, nothing stands outside it
    expect(right(late.slice(0, 80).map((t) => t.txid))).toBeCloseTo(10 * 11 / 12, 9);
    expect(bottom).toBeCloseTo(10, 9);
    // right after the last small square, in reading order
    expect(block.slots.get('big')).toEqual({ x: 3, y: 7, size: 5 });
  });

  it('stays at the narrowest width when no wider one shortens the longer side', () => {
    // Five edge-4 squares (vsize 15: round(sqrt(16.5)) = 4): two per row at
    // widths 10 and 11 (12 deep), three per row at 12 (8 deep, 12 wide).
    const five = Array.from({ length: 5 }, (_, i) => tx(`q${i}`, 1, 15));
    const block = layOutBlock(five, 'block', { unitVbytes: 1, gridWidth: 10 });
    expect([block.width, block.height]).toEqual([10, 12]);
  });

  it('keeps rows that fit at their own scale', () => {
    const small = layOutBlock([tx('a', 1, 100), tx('b', 1, 100)], 'block', grid);
    expect(gridScale(small, 86)).toBe(1);
    expect(gridScale(layOutBlock([tx('a', 1, 100), tx('b', 1, 100)], 'fee', grid), 86)).toBe(1);
  });

  it('scales the Bitmap drawing to the grid, up as well as down', () => {
    const bitmap = layOutBlock([tx('a', 1, 100, { value: 1e9 })], 'bitmap', grid);
    expect(gridScale(bitmap, 86)).toBe(86 / Math.max(bitmap.width, bitmap.height));
    expect(gridScale(bitmap, 86)).toBeGreaterThan(1);
  });
});
