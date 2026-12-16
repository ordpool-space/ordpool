import { MondrianLayout } from 'ordpool-parser';
import { defaultMempoolFeeColors } from '@app/app.constants';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { byFeeRate, cubeColor, cubeSize, layoutMempoolCubes, vbytesPerUnit } from './mempool-cube-layout';

const tx = (txid: string, fee: number, vsize: number, extra: Partial<TransactionStripped> = {}): TransactionStripped =>
  ({ txid, fee, vsize, value: 0, ...extra });

const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

describe('cube sizes', () => {
  it('uses the 2D drawing\'s unit: a full block spans its resolution', () => {
    expect(vbytesPerUnit(1_000_000, 86)).toBeCloseTo(1_000_000 / Math.pow(86 / 1.02, 2), 9);
  });

  it('gives a cube an area that follows the vsize, one unit at least', () => {
    const unit = 100;
    expect(cubeSize(10, unit)).toBe(1);
    expect(cubeSize(400, unit)).toBe(2); // sqrt(4.4) rounds to 2
    expect(cubeSize(10_000, unit)).toBe(10); // sqrt(110) rounds to 10
  });
});

describe('layoutMempoolCubes', () => {
  const txs = [
    tx('c', 100, 100),            // 1 sat/vB
    tx('a', 5_000, 1_000),        // 5 sat/vB
    tx('b', 2_000, 200, { rate: 50 }), // effective 50 sat/vB (a CPFP child)
    tx('d', 100, 100),            // 1 sat/vB, ties with c
  ];

  it('orders by the effective fee rate, ties by txid', () => {
    expect([...txs].sort(byFeeRate).map((t) => t.txid)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('places the cubes exactly as the bitmap Mondrian layout does for that order', () => {
    const unit = 100;
    const layout = layoutMempoolCubes(txs, unit);
    const sizes = ['b', 'a', 'c', 'd'].map((id) => cubeSize(txs.find((t) => t.txid === id)!.vsize, unit)); // why: ids from the fixture above
    const mondrian = new MondrianLayout(sizes);
    ['b', 'a', 'c', 'd'].forEach((id, i) => {
      expect(layout.slots.get(id)).toEqual({ x: mondrian.slots[i].position.x, z: mondrian.slots[i].position.y, size: mondrian.slots[i].size });
    });
    expect({ width: layout.width, depth: layout.depth }).toEqual({ width: mondrian.getSize().width, depth: mondrian.getSize().height });
    expect(layout.maxSize).toBe(Math.max(...sizes));
  });

  it('gives the same set the same layout in any input order', () => {
    const a = layoutMempoolCubes(txs, 100);
    const b = layoutMempoolCubes([...txs].reverse(), 100);
    expect([...b.slots.entries()].sort()).toEqual([...a.slots.entries()].sort());
  });
});

describe('cubeColor', () => {
  it('takes the 2D drawing\'s fee-level colour by the transaction\'s own fee rate', () => {
    // 1 sat/vB: level 1 (between 1 and 2); 0.5 sat/vB: level 0.
    expect(cubeColor(tx('x', 100, 100))).toEqual(rgb(defaultMempoolFeeColors[1]));
    expect(cubeColor(tx('x', 50, 100))).toEqual(rgb(defaultMempoolFeeColors[0]));
    // The effective rate orders the cube; its colour is its own rate, as in 2D.
    expect(cubeColor(tx('x', 100, 100, { rate: 50 }))).toEqual(rgb(defaultMempoolFeeColors[1]));
  });

  it('takes the last colour above the top level', () => {
    expect(cubeColor(tx('x', 5_000_000, 100))).toEqual(rgb(defaultMempoolFeeColors[defaultMempoolFeeColors.length - 1]));
  });

  it('colours an accelerated transaction purple', () => {
    expect(cubeColor(tx('x', 100, 100, { acc: true }))).toEqual(rgb('8f5ff6'));
  });
});
