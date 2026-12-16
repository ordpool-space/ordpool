import { MondrianLayout } from 'ordpool-parser';
import { defaultMempoolFeeColors, feeLevels } from '@app/app.constants';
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

const feePalette: Rgb[] = defaultMempoolFeeColors.map((hex) => [
  parseInt(hex.slice(0, 2), 16) / 255,
  parseInt(hex.slice(2, 4), 16) / 255,
  parseInt(hex.slice(4, 6), 16) / 255,
]);
/** The 2D drawing's colour for an accelerated transaction (utils.ts, defaultAuditColors.accelerated). */
const ACCELERATED: Rgb = [0x8f / 255, 0x5f / 255, 0xf6 / 255];

/**
 * A transaction's colour: the 2D drawing's fee-level palette by its own fee
 * rate (fee / vsize, as defaultColorFunction colours), purple when it is
 * accelerated.
 */
export function cubeColor(tx: TransactionStripped): Rgb {
  if (tx.acc) {
    return ACCELERATED;
  }
  const rate = tx.fee / tx.vsize;
  const level = feeLevels.findIndex((lvl) => Math.max(0, rate) < lvl) - 1;
  return feePalette[level] ?? feePalette[feePalette.length - 1];
}
