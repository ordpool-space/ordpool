import { logTxSize, MondrianLayout } from 'ordpool-parser';
import { defaultMempoolFeeColors } from '@app/app.constants';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { cubeColor, hexToRgb, layoutMempoolCubes, NO_FILTER, txFlags } from './mempool-cube-layout';
import { arrangeBlock, BLOCK_ARRANGEMENTS, gridScale } from '@components/_ordpool/block-layout/block-arrangement';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import { ordpoolColorFunction, ordpoolFilterMatch } from '@components/block-overview-graph/utils';
import TxView from '@components/block-overview-graph/tx-view';
import { TransactionFlags } from '@app/shared/filters.utils';

const tx = (txid: string, fee: number, vsize: number, extra: Partial<TransactionStripped> = {}): TransactionStripped =>
  ({ txid, fee, vsize, value: 0, ...extra });

const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// Square sizes and the orders are the shared core's (block-arrangement.spec.ts);
// here: the cubes stand where the 2D drawing puts the squares.
describe('layoutMempoolCubes', () => {
  const txs = [
    tx('c', 100, 100, { value: 5_000 }),
    tx('a', 5_000, 1_000, { value: 120_000_000 }),
    tx('b', 2_000, 200, { rate: 50, value: 2_000_000 }),
    tx('d', 100, 100, { value: 400 }),
  ];
  const opts = { unitVbytes: 100, gridWidth: 86 };

  for (const arrangement of BLOCK_ARRANGEMENTS) {
    it(`puts every cube where the 2D drawing puts the square (${arrangement})`, () => {
      const layout = layoutMempoolCubes(txs, arrangement, opts);
      const block = arrangeBlock(txs, arrangement, opts);
      const k = gridScale(block, arrangement, 86);
      for (const t of txs) {
        const s = block.slots.get(t.txid);
        expect(layout.slots.get(t.txid)).toEqual(s ? { x: s.x * k, z: s.y * k, size: s.size * k } : undefined);
      }
      expect({ width: layout.width, depth: layout.depth, maxSize: layout.maxSize })
        .toEqual({ width: block.width * k, depth: block.height * k, maxSize: block.maxSize * k });
    });
  }

  it('draws the Bitmap arrangement as the bitmap, fitted to the grid', () => {
    const layout = layoutMempoolCubes(txs, 'bitmap', opts);
    const sizes = txs.map((t) => logTxSize(t.value));
    const mondrian = new MondrianLayout(sizes);
    const k = 86 / Math.max(mondrian.getSize().width, mondrian.getSize().height);
    txs.forEach((t, i) => {
      expect(layout.slots.get(t.txid)).toEqual({ x: mondrian.slots[i].position.x * k, z: mondrian.slots[i].position.y * k, size: mondrian.slots[i].size * k });
    });
  });

  it('takes the highest effective fee rate first in fee order', () => {
    expect(layoutMempoolCubes(txs, 'fee', opts).slots.get('b')).toEqual({ x: 0, z: 0, size: 1 });
    expect(layoutMempoolCubes(txs, 'block', opts).slots.get('c')).toEqual({ x: 0, z: 0, size: 1 });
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
