import { logTxSize } from 'ordpool-parser';
import { DEMO_BLOCK, drawDemo } from './demo-block';

const at = (layout: 'block' | 'fee' | 'bitmap', name: string) => drawDemo(layout).squares.find((s) => s.tx.name === name)!;

describe('the demo block', () => {
  it.each(['block', 'fee', 'bitmap'] as const)('%s: places all fifteen squares inside the drawing, none on another', (layout) => {
    const { squares, side } = drawDemo(layout);
    expect(squares.map((s) => s.number)).toEqual(DEMO_BLOCK.map((_, i) => i + 1));
    expect(DEMO_BLOCK).toHaveLength(15);
    const taken = new Set<string>();
    for (const s of squares) {
      for (let x = s.x; x < s.x + s.size; x++) {
        for (let y = s.y; y < s.y + s.size; y++) {
          expect(taken.has(`${x},${y}`)).toBe(false);
          taken.add(`${x},${y}`);
          expect(x < side && y < side).toBe(true);
        }
      }
    }
  });

  it('keeps the coinbase first and at the top left in every layout', () => {
    for (const layout of ['block', 'fee', 'bitmap'] as const) {
      expect(drawDemo(layout).squares[0]).toMatchObject({ x: 0, y: 0, number: 1, tx: { name: 'Coinbase' } });
    }
  });

  it('keeps the block\'s own order in block order and bitmap, and sorts by fee rate, highest first', () => {
    const ids = DEMO_BLOCK.map((tx) => tx.txid);
    expect(drawDemo('block').squares.map((s) => s.tx.txid)).toEqual(ids);
    expect(drawDemo('bitmap').squares.map((s) => s.tx.txid)).toEqual(ids);
    const rates = drawDemo('fee').squares.slice(1).map((s) => s.rate);
    expect(rates).toEqual([...rates].sort((a, b) => b - a));
    // The one paid for outside the block falls to the end by fee rate.
    expect(at('block', 'Paid the miner directly').number).toBe(8);
    expect(at('fee', 'Paid the miner directly').number).toBe(15);
  });

  it('selects parent and child by the rate they pay together', () => {
    const [parent, child] = [DEMO_BLOCK[1], DEMO_BLOCK[2]];
    const together = (parent.fee + child.fee) / (parent.vsize + child.vsize);
    expect(parent.rate).toBeCloseTo(together, 1);
    expect(child.rate).toBe(parent.rate);
    expect(at('fee', 'Parent').number).toBe(2);
    expect(at('fee', 'Child, pays for its parent').number).toBe(3);
  });

  it('shows a late, small transaction above an earlier, large one: it filled a gap', () => {
    const { squares } = drawDemo('block');
    expect(squares.some((late) => squares.some((early) => early.number < late.number && early.size > late.size && late.y < early.y))).toBe(true);
  });

  it('sizes the bitmap by the value moved', () => {
    for (const s of drawDemo('bitmap').squares) {
      expect(s.size).toBe(logTxSize(s.tx.value));
    }
    expect(at('bitmap', '800 BTC on the move').size).toBe(6);
    expect(at('bitmap', 'Inscription').size).toBe(1);
    expect(at('block', '800 BTC on the move').size).toBe(1);
    expect(at('block', 'Inscription').size).toBe(6);
  });
});
