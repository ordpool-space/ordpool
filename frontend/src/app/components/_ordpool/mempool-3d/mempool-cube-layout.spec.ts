import { MondrianLayout } from 'ordpool-parser';
import { defaultMempoolFeeColors } from '@app/app.constants';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { byFeeRate, cubeColor, cubeSize, hexToRgb, layoutMempoolCubes, NO_FILTER, txFlags, vbytesPerUnit } from './mempool-cube-layout';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import { ordpoolColorFunction, ordpoolFilterMatch } from '@components/block-overview-graph/utils';
import TxView from '@components/block-overview-graph/tx-view';
import { TransactionFlags } from '@app/shared/filters.utils';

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
  const backdrop = [0.1, 0.2, 0.3] as const;
  const cat21 = OrdpoolTransactionFlags.ordpool_cat21.toString();
  const inscription = OrdpoolTransactionFlags.ordpool_inscription.toString();
  const twoD = (t: TransactionStripped, match: boolean) => ordpoolColorFunction(t as unknown as TxView, 0, match);
  const over = (c: { r: number; g: number; b: number; a: number }) =>
    [c.r * c.a + backdrop[0] * (1 - c.a), c.g * c.a + backdrop[1] * (1 - c.a), c.b * c.a + backdrop[2] * (1 - c.a)];

  it('takes the 2D drawing\'s fee-level colour by the transaction\'s own fee rate when no chip is active', () => {
    expect(cubeColor(tx('x', 100, 100), NO_FILTER, backdrop)).toEqual(rgb(defaultMempoolFeeColors[1]));
    expect(cubeColor(tx('x', 50, 100), NO_FILTER, backdrop)).toEqual(rgb(defaultMempoolFeeColors[0]));
    // The effective rate orders the cube; its colour is its own rate, as in 2D.
    expect(cubeColor(tx('x', 100, 100, { rate: 50 }), NO_FILTER, backdrop)).toEqual(rgb(defaultMempoolFeeColors[1]));
  });

  it('greys out a transaction the chips filter away, exactly as the 2D drawing does, laid over the backdrop', () => {
    const plain = tx('x', 100, 100);
    const filter = { flags: BigInt(inscription), mode: 'or' as const };
    expect(cubeColor(plain, filter, backdrop)).toEqual(over(twoD(plain, false)));
    expect(cubeColor(plain, filter, backdrop)).not.toEqual(rgb(defaultMempoolFeeColors[1]));
  });

  it('keeps the fee colour of a transaction the chips match', () => {
    const insc = tx('x', 100, 100, { flags: inscription });
    expect(cubeColor(insc, { flags: BigInt(inscription), mode: 'or' }, backdrop)).toEqual(rgb(defaultMempoolFeeColors[1]));
  });

  it('draws a cat in its own colour whatever the filter, as the 2D drawing does', () => {
    const cat = tx('x', 100, 100, { flags: cat21 });
    expect(cubeColor(cat, NO_FILTER, backdrop)).toEqual(over(twoD(cat, true)));
  });

  it('matches like the 2D drawing in both modes', () => {
    const both = BigInt(inscription) | BigInt(cat21);
    const insc = BigInt(inscription);
    expect(ordpoolFilterMatch(insc, both, 'and')).toBe(false);
    expect(ordpoolFilterMatch(insc, both, 'or')).toBe(true);
    expect(ordpoolFilterMatch(0n, 0n, 'or')).toBe(true);
    expect(ordpoolFilterMatch(insc, insc, 'nor')).toBe(false);
  });

  it('counts acceleration as a flag, as TxView does', () => {
    expect(txFlags(tx('x', 1, 1, { acc: true, flags: '1' })) & TransactionFlags.acceleration).toBe(TransactionFlags.acceleration);
    expect(txFlags(tx('x', 1, 1))).toBe(0n);
  });
});

describe('hexToRgb', () => {
  it('reads short and long hex, and refuses anything else', () => {
    expect(hexToRgb('#0b1018')).toEqual([0x0b / 255, 0x10 / 255, 0x18 / 255]);
    expect(hexToRgb(' #fff ')).toEqual([1, 1, 1]);
    expect(hexToRgb('var(--x)')).toBeNull();
  });
});
