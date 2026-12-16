import { logTxSize, MondrianLayout } from 'ordpool-parser';
import { BlockLayout } from '@components/block-overview-graph/block-scene';
import TxView from '@components/block-overview-graph/tx-view';
import { TransactionStripped } from '@interfaces/node-api.interface';

/**
 * How the transactions of a block are laid out, in every view (projected and
 * mined blocks, 2D and 3D). See docs/block-visualisation-concept.md.
 *
 * - `block`: block order (a projected block's template order), squares sized
 *   by vsize, packed in rows.
 * - `fee`: effective fee rate descending, squares sized by vsize, packed in rows.
 * - `bitmap`: the Bitmap community's drawing, unchanged: block order, squares
 *   sized by output value (`logTxSize`), packed by `MondrianLayout`.
 */
export type BlockLayoutKind = 'block' | 'fee' | 'bitmap';

export const BLOCK_LAYOUTS: readonly BlockLayoutKind[] = ['block', 'fee', 'bitmap'];

export const DEFAULT_BLOCK_LAYOUT: BlockLayoutKind = 'block';

export function isBlockLayoutKind(value: unknown): value is BlockLayoutKind {
  return typeof value === 'string' && (BLOCK_LAYOUTS as readonly string[]).includes(value);
}

/**
 * Where one transaction's square stands, in grid units, in reading
 * direction: x runs to the right, y runs down, (0, 0) is the top left corner
 * and the first square read.
 */
export interface LaidOutSlot {
  x: number;
  y: number;
  size: number;
}

export interface LaidOutBlock {
  /** Every transaction's square, keyed by txid. */
  slots: Map<string, LaidOutSlot>;
  /** The txids in the order they were placed. */
  order: string[];
  /** Extent of the squares, in grid units. */
  width: number;
  height: number;
  /** Edge of the largest square. */
  maxSize: number;
}

export interface LayoutOptions {
  /** Virtual bytes one grid unit stands for (`vbytesPerUnit`). */
  unitVbytes: number;
  /** Width of the rows packing, in grid units: the 2D drawing's resolution. */
  gridWidth: number;
}

/**
 * Virtual bytes one grid unit stands for: the 2D drawing's scale
 * (block-scene.ts), so a full block spans about `resolution` units a side.
 */
export function vbytesPerUnit(blockVSize: number, resolution: number): number {
  return blockVSize / Math.pow(resolution / 1.02, 2);
}

/**
 * Edge of a transaction's square in the rows packing: its area follows its
 * vsize, bounded by the grid width. The 2D drawing's `txSize`.
 */
export function rowSquareSize(vsize: number, unitVbytes: number, gridWidth: number): number {
  const scale = Math.max(1, Math.round(Math.sqrt(1.1 * vsize / unitVbytes)));
  return Math.min(gridWidth, scale);
}

/**
 * The fee rate a transaction is ordered by: the effective (package) rate the
 * backend sends, else its own fee per vbyte. The 2D drawing's `TxView.feerate`.
 */
export function effectiveFeeRate(tx: TransactionStripped): number {
  return tx.rate || tx.fee / tx.vsize;
}

/**
 * The transactions in the order the layout places them. Block and
 * bitmap keep the order they are given in (block or template order); fee
 * sorts by effective fee rate, highest first, keeping that order for ties.
 *
 * The coinbase stays first in every layout, so a block does not move it when
 * it is mined: a first transaction without a fee is the coinbase (the rule
 * upstream's fee statistics use, backend `Common.calcEffectiveFeeStatistics`), the
 * real one in a mined block, the placeholder in a projected one.
 */
export function orderTransactions<T extends TransactionStripped>(txs: readonly T[], layout: BlockLayoutKind): T[] {
  if (layout !== 'fee') {
    return [...txs];
  }
  const coinbase = txs.length && !txs[0].fee ? txs[0] : null;
  const rest = coinbase ? txs.slice(1) : [...txs];
  rest.sort((a, b) => effectiveFeeRate(b) - effectiveFeeRate(a));
  return coinbase ? [coinbase, ...rest] : rest;
}

/**
 * Grid units per layout unit, so a block fits the views' square grid of
 * `gridWidth` units a side: rows packed wider than the grid (see
 * `packRows`) shrink to it, the Bitmap drawing, which has its own size, is
 * scaled to it up or down.
 */
export function gridScale(block: LaidOutBlock, gridWidth: number): number {
  return gridWidth / Math.max(1, block.width, block.height);
}

/** Places every transaction of a block for `layout`. */
export function layOutBlock(txs: readonly TransactionStripped[], layout: BlockLayoutKind, opts: LayoutOptions): LaidOutBlock {
  const ordered = orderTransactions(txs, layout);
  return layout === 'bitmap' ? packBitmap(ordered) : packRows(ordered, opts);
}

/**
 * The rows packing: each square goes into the first row, from the top,
 * where it fits, left to right; a later small square can fill a gap an
 * earlier large one left. The 2D drawing's `BlockLayout`, unchanged; its
 * first row is the top row here.
 *
 * A block is drawn as a square. Packed to the grid's width, a block can need
 * more rows than that: a large transaction late in the order finds every
 * row above it full and opens new rows below. The rows are then packed
 * wider, at the width whose longer side, width or height, is the shortest,
 * so the block fills its square as far as its squares allow before it is
 * scaled to the grid (`gridScale`). The height does not fall evenly with
 * the width (large squares fit a row only at some widths), so every width is
 * tried, up to the first one that alone is longer than the best found.
 */
function packRows(ordered: readonly TransactionStripped[], { unitVbytes, gridWidth }: LayoutOptions): LaidOutBlock {
  const sizes = ordered.map((tx) => rowSquareSize(tx.vsize, unitVbytes, gridWidth));
  let best = packRowsAt(ordered, sizes, gridWidth);
  for (let width = gridWidth + 1; width < longerSide(best); width++) {
    const block = packRowsAt(ordered, sizes, width);
    if (longerSide(block) < longerSide(best)) {
      best = block;
    }
  }
  return best;
}

function longerSide(block: LaidOutBlock): number {
  return Math.max(block.width, block.height);
}

function packRowsAt(ordered: readonly TransactionStripped[], sizes: readonly number[], width: number): LaidOutBlock {
  const layout = new BlockLayout({ width, height: width });
  const slots = new Map<string, LaidOutSlot>();
  const order: string[] = [];
  let maxSize = 0;
  ordered.forEach((tx, i) => {
    const size = sizes[i];
    const position = layout.insert(layoutEntry(tx), size);
    slots.set(tx.txid, { x: position.x, y: position.y, size });
    order.push(tx.txid);
    maxSize = Math.max(maxSize, size);
  });
  return { slots, order, width, height: layout.rows.length, maxSize };
}

/**
 * The Bitmap drawing: sizes from the output value, `MondrianLayout` from
 * ordpool-parser. Its y already runs down, the first square is top left.
 */
function packBitmap(ordered: readonly TransactionStripped[]): LaidOutBlock {
  const mondrian = new MondrianLayout(ordered.map((tx) => logTxSize(tx.value)));
  const slots = new Map<string, LaidOutSlot>();
  const order: string[] = [];
  let maxSize = 0;
  ordered.forEach((tx, i) => {
    const slot = mondrian.slots[i];
    slots.set(tx.txid, { x: slot.position.x, y: slot.position.y, size: slot.size });
    order.push(tx.txid);
    maxSize = Math.max(maxSize, slot.size);
  });
  const { width, height } = mondrian.getSize();
  return { slots, order, width, height, maxSize };
}

/**
 * What `BlockLayout` reads of a transaction: its id, its fee rate (for the
 * row averages) and a hook it reports the grid position to.
 */
function layoutEntry(tx: TransactionStripped): TxView {
  const entry = { txid: tx.txid, feerate: effectiveFeeRate(tx), applyGridPosition: (): void => undefined };
  return entry as unknown as TxView;
}
