import { MondrianLayout } from 'ordpool-parser';
import { ordpoolColorFunction, ordpoolFilterMatch } from '@components/block-overview-graph/utils';
import TxView from '@components/block-overview-graph/tx-view';
import { FilterMode, TransactionFlags } from '@app/shared/filters.utils';
import { TransactionStripped } from '@interfaces/node-api.interface';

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
 * Virtual bytes one grid unit stands for: the 2D block drawing's formula
 * (block-scene.ts), so a full block spans about `resolution` units on a side
 * in both views.
 */
export function vbytesPerUnit(blockVSize: number, resolution: number): number {
  return blockVSize / Math.pow(resolution / 1.02, 2);
}

/** Edge length of a transaction's cube: its area follows its vsize, as the 2D drawing's squares do. */
export function cubeSize(vsize: number, unitVbytes: number): number {
  return Math.max(1, Math.round(Math.sqrt(1.1 * vsize / unitVbytes)));
}

/** The fee rate a transaction is ordered by: the effective rate the backend sends, else its own fee / vsize. */
export function orderingRate(tx: TransactionStripped): number {
  return tx.rate ?? tx.fee / tx.vsize;
}

/**
 * Highest fee rate first, the order the next block is filled in. Ties are
 * broken by txid, so the same set always gives the same layout.
 */
export function byFeeRate(a: TransactionStripped, b: TransactionStripped): number {
  return orderingRate(b) - orderingRate(a) || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0);
}

/**
 * Packs the transactions with the bitmap protocol's Mondrian layout (from
 * Bitfeed's TxMondrianPoolScene), in fee-rate order: the highest fee rates
 * take the first rows.
 */
export function layoutMempoolCubes(txs: readonly TransactionStripped[], unitVbytes: number): MempoolCubeLayout {
  const ordered = [...txs].sort(byFeeRate);
  const sizes = ordered.map((tx) => cubeSize(tx.vsize, unitVbytes));
  const mondrian = new MondrianLayout(sizes);
  const slots = new Map<string, CubeSlot>();
  let maxSize = 0;
  for (let i = 0; i < ordered.length; i++) {
    const slot = mondrian.slots[i];
    slots.set(ordered[i].txid, { x: slot.position.x, z: slot.position.y, size: slot.size });
    maxSize = Math.max(maxSize, slot.size);
  }
  const { width, height } = mondrian.getSize();
  return { slots, width, depth: height, maxSize };
}

/** RGB in 0..1. */
export type Rgb = readonly [number, number, number];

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
 * A transaction's cube colour: the 2D drawing's own colour function
 * (ordpoolColorFunction) with the same filter match, so both views colour a
 * transaction alike. That function gives some colours with transparency (a
 * filtered-out transaction, a cat); a cube is opaque, so those are laid over
 * `backdrop`, the colour the 2D drawing's canvas shows through.
 */
export function cubeColor(tx: TransactionStripped, filter: CubeFilter, backdrop: Rgb): Rgb {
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
