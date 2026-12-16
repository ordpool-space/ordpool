import { LayoutOptions, layOutBlock, BlockLayoutKind, gridScale } from '@components/_ordpool/block-layout/block-layout';
import { ordpoolColorFunction, ordpoolFilterMatch } from '@components/block-overview-graph/utils';
import TxView from '@components/block-overview-graph/tx-view';
import { FilterMode, TransactionFlags } from '@app/shared/filters.utils';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';

/** Where one transaction's cube stands: its corner on the floor grid and its edge length. */
export interface CubeSlot {
  x: number;
  z: number;
  size: number;
}

export interface MempoolCubeLayout {
  /** Every transaction's cube, keyed by txid. */
  slots: Map<string, CubeSlot>;
  /** Extent of the floor the cubes cover, in grid units. */
  width: number;
  depth: number;
  /** Edge of the largest cube. */
  maxSize: number;
}

/**
 * The cubes for a block laid out with the shared core (block order, fee rate
 * or the Bitmap drawing), fitted to the grid the 2D drawing uses, so a cube
 * stands where the 2D drawing puts the transaction's square. The 2D
 * drawing's reading direction (x right, y down) becomes the floor's x and z.
 */
export function layoutMempoolCubes(txs: readonly TransactionStripped[], layout: BlockLayoutKind, opts: LayoutOptions): MempoolCubeLayout {
  const block = layOutBlock(txs, layout, opts);
  const k = gridScale(block, opts.gridWidth);
  const slots = new Map<string, CubeSlot>();
  for (const [id, s] of block.slots) {
    slots.set(id, { x: s.x * k, z: s.y * k, size: s.size * k });
  }
  return { slots, width: block.width * k, depth: block.height * k, maxSize: block.maxSize * k };
}

/** RGB in 0..1. */
export type Rgb = readonly [number, number, number];

/** The coinbase placeholder's colour, the 2D drawing's: the panel tone (--panel-bg, #26262f), an empty, reserved place. */
export const COINBASE_PLACEHOLDER_RGB: Rgb = [0x26 / 255, 0x26 / 255, 0x2f / 255];

/** The active filter chips: the flags they stand for and how they combine. */
export interface CubeFilter {
  flags: bigint;
  mode: FilterMode;
}

/** No chip active: every transaction matches. */
export const NO_FILTER: CubeFilter = { flags: 0n, mode: 'or' };

/** A transaction's flags as the 2D drawing reads them (TxView.bigintFlags): acceleration counts as a flag. */
export function txFlags(tx: TransactionStripped): bigint {
  return tx.flags ? BigInt(tx.flags) | (tx.acc ? TransactionFlags.acceleration : 0n) : 0n;
}

/**
 * A transaction's cube colour: the coinbase placeholder's panel tone, else the 2D drawing's own colour function
 * (ordpoolColorFunction) with the same filter match, so both views colour a
 * transaction alike. That function gives some colours with transparency (a
 * filtered-out transaction, a cat); a cube is opaque, so those are laid over
 * `backdrop`, the colour the 2D drawing's canvas shows through.
 */
export function cubeColor(tx: TransactionStripped, filter: CubeFilter, backdrop: Rgb): Rgb {
  if (isCoinbasePlaceholder(tx.txid)) {
    return COINBASE_PLACEHOLDER_RGB;
  }
  const match = ordpoolFilterMatch(txFlags(tx), filter.flags, filter.mode);
  // ordpoolColorFunction reads fee, vsize and flags, all on TransactionStripped.
  const c = ordpoolColorFunction(tx as unknown as TxView, Date.now() / 1000, match);
  const a = c.a ?? 1;
  return [c.r * a + backdrop[0] * (1 - a), c.g * a + backdrop[1] * (1 - a), c.b * a + backdrop[2] * (1 - a)];
}

/** A CSS hex colour (#rgb or #rrggbb) as RGB; null when it is not one. */
export function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
