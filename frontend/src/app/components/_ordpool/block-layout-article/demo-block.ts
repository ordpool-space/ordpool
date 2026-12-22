import { TransactionStripped } from '@interfaces/node-api.interface';
import { effectiveFeeRate, layOutBlock, LaidOutBlock, BlockLayoutKind } from '@components/_ordpool/block-layout/block-layout';

/** One transaction of the demo block, with what it is. */
export interface DemoTransaction extends TransactionStripped {
  name: string;
}

const BTC = 100_000_000;

/** A demo transaction paying `feeRate`; `packageRate` is the rate it is selected by, when that is another one. */
function demoTx(name: string, vsize: number, feeRate: number, value: number, packageRate = feeRate): DemoTransaction {
  return { name, txid: name, vsize, fee: vsize * feeRate, value, rate: packageRate, flags: '0' };
}

/** What the parent and the child of the demo block pay together: (150 * 2 + 200 * 102) / 350. */
const PACKAGE_RATE = 59.14;

/**
 * A made-up block, small enough to follow square by square, in block order.
 * It holds one case for each thing the article explains: a parent paid for by
 * its child, a small transaction moving a lot of value, a large one moving
 * almost none, and one standing ahead of its fee rate.
 */
export const DEMO_BLOCK: readonly DemoTransaction[] = [
  demoTx('Coinbase', 320, 0, 3.15 * BTC),
  demoTx('Parent', 150, 2, 0.6 * BTC, PACKAGE_RATE),
  demoTx('Child, pays for its parent', 200, 102, 0.5 * BTC, PACKAGE_RATE),
  demoTx('Payment', 140, 40, 0.02 * BTC),
  demoTx('Exchange payout', 1_300, 30, 45 * BTC),
  demoTx('Payment', 220, 25, 0.004 * BTC),
  demoTx('800 BTC on the move', 140, 20, 800 * BTC),
  demoTx('Paid the miner directly', 560, 3, 0.09 * BTC),
  demoTx('Many small coins into one', 2_200, 12, 0.4 * BTC),
  demoTx('Cat mint', 150, 10, 0.0008 * BTC),
  demoTx('Inscription', 5_000, 8, 546),
  demoTx('Rune mint', 170, 7, 546),
  demoTx('Payment', 140, 6, 1.4 * BTC),
  demoTx('Payment', 220, 5, 0.03 * BTC),
  demoTx('Payment', 140, 4, 0.001 * BTC),
].map((tx, i) => ({ ...tx, txid: `demo-${i}` }));

/** The scale of the demo's rows: the smallest squares are one unit, the inscription is six. */
const DEMO_SCALE = { unitVbytes: 140, gridWidth: 9 };

export interface DemoSquare {
  tx: DemoTransaction;
  /** 1 for the first square placed. */
  number: number;
  x: number;
  y: number;
  size: number;
  /** The rate the fee layout sorts by, sat/vB. */
  rate: number;
}

export interface DemoDrawing {
  squares: DemoSquare[];
  /** Edge of the square the drawing stands in, in grid units. */
  side: number;
}

/** The demo block in `layout`, placed by the same code that draws every block. */
export function drawDemo(layout: BlockLayoutKind): DemoDrawing {
  const block: LaidOutBlock = layOutBlock(DEMO_BLOCK, layout, DEMO_SCALE);
  const byId = new Map(DEMO_BLOCK.map((tx) => [tx.txid, tx]));
  const squares = block.order.map((txid, i) => {
    const tx = byId.get(txid) as DemoTransaction;
    return { tx, number: i + 1, rate: effectiveFeeRate(tx), ...(block.slots.get(txid) as { x: number; y: number; size: number }) };
  });
  return { squares, side: Math.max(block.width, block.height) };
}
