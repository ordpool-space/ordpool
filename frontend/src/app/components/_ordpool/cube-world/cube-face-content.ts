import { formatSatAmount, formatSats, isSatAmount } from 'ordpool-sdk';
import { DigitalArtifactType, isOrdpoolFlagShownAt, OrdpoolFlagKey, OrdpoolTransactionFlags } from 'ordpool-parser';

/**
 * What the faces of a transaction's cube show up close, as on the block
 * timeline's iso cube: the fee rate on top, the transaction's own artifact
 * on one side with its facts beside it, and the money flow and a QR code to
 * its page on the two sides behind. Pure, no three.js and no canvas.
 */
export type FaceRole = 'fee' | 'artifact' | 'facts' | 'flow' | 'qr';

/**
 * The role of each face in three's BoxGeometry order (+X, -X, +Y, -Y, +Z, -Z).
 * Seen from the iso view (from +X +Y +Z), +Z is the left face and +X the right
 * one, as artifact and facts sit on the timeline cube; the walk starts looking
 * towards -Z, so the artifacts face the walker. The floor side shows nothing.
 */
export const FACE_ROLES: ReadonlyArray<FaceRole | null> = ['facts', 'qr', 'fee', null, 'artifact', 'flow'];

/** What a cube knows of its transaction before anything is loaded: the block summary's fields. */
export interface FaceTx {
  txid: string;
  fee: number;
  vsize: number;
  /** Sum of the outputs, in sats. */
  value: number;
  /** Effective fee rate in sat/vB, when the summary carries one. */
  rate?: number;
  /** Ordpool and upstream flags as the summary carries them. */
  flags: bigint;
}

/** The protocols a facts face names, in this order, with the label the filter chips use. */
const PROTOCOLS: ReadonlyArray<[OrdpoolFlagKey, string]> = [
  ['ordpool_inscription', 'Inscription'],
  ['ordpool_rune', 'Rune'],
  ['ordpool_cat21', 'CAT-21'],
  ['ordpool_brc20', 'BRC-20'],
  ['ordpool_stamp', 'Stamp'],
  ['ordpool_src20', 'SRC-20'],
  ['ordpool_src721', 'SRC-721'],
  ['ordpool_src101', 'SRC-101'],
  ['ordpool_counterparty', 'Counterparty'],
  ['ordpool_atomical', 'Atomical'],
  ['ordpool_alkanes', 'Alkanes'],
  ['ordpool_labitbu', 'Labitbu'],
  ['ordpool_ots', 'OpenTimestamps'],
];

function has(flags: bigint, key: OrdpoolFlagKey, height: number | null | undefined, network: string): boolean {
  return (flags & OrdpoolTransactionFlags[key]) !== 0n && isOrdpoolFlagShownAt(key, height, network);
}

/**
 * The protocols a transaction carries at `height` (null: not yet mined), each
 * only where it can exist (ORDPOOL_FLAG_WINDOWS): a flag outside its window is
 * never named.
 */
export function protocolsOf(flags: bigint, height: number | null | undefined, network: string): string[] {
  return PROTOCOLS.filter(([key]) => has(flags, key, height, network)).map(([, label]) => label);
}

/**
 * Whether the transaction's flags (each within its window) promise an
 * artifact worth parsing the full transaction for. OpenTimestamps is not
 * one: it carries nothing to draw.
 */
export function mayCarryArtifact(flags: bigint, height: number | null | undefined, network: string): boolean {
  return PROTOCOLS.some(([key]) => key !== 'ordpool_ots' && has(flags, key, height, network));
}

/** The flag that stands for each artifact type, for its window. */
const TYPE_FLAG: Record<DigitalArtifactType, OrdpoolFlagKey> = {
  [DigitalArtifactType.Inscription]: 'ordpool_inscription',
  [DigitalArtifactType.Cat21]: 'ordpool_cat21',
  [DigitalArtifactType.Runestone]: 'ordpool_rune',
  [DigitalArtifactType.Atomical]: 'ordpool_atomical',
  [DigitalArtifactType.Labitbu]: 'ordpool_labitbu',
  [DigitalArtifactType.Counterparty]: 'ordpool_counterparty',
  [DigitalArtifactType.Stamp]: 'ordpool_stamp',
  [DigitalArtifactType.Src20]: 'ordpool_src20',
  [DigitalArtifactType.Src721]: 'ordpool_src721',
  [DigitalArtifactType.Src101]: 'ordpool_src101',
};

/** The label of the protocol an artifact belongs to, as protocolsOf names it. */
export function protocolOf(type: DigitalArtifactType): string {
  const flag = TYPE_FLAG[type];
  return PROTOCOLS.find(([key]) => key === flag)?.[1] ?? type;
}

/** The artifacts that can exist at `height`, in the parser's order. */
export function artifactsShownAt<T extends { type: DigitalArtifactType }>(artifacts: readonly T[], height: number | null | undefined, network: string): T[] {
  return artifacts.filter((a) => isOrdpoolFlagShownAt(TYPE_FLAG[a.type], height, network));
}

/** Artifacts an inscription in the same transaction wins over: a minted cat (it stands on the top instead) and a runestone. */
const YIELDS_TO_INSCRIPTION: ReadonlySet<DigitalArtifactType> = new Set([DigitalArtifactType.Cat21, DigitalArtifactType.Runestone]);

/**
 * The artifact the artifact face shows: the first in the parser's order
 * (DigitalArtifactsParserService.parse, the order the tooltip lists them),
 * except that an inscription wins over a cat or a runestone listed before
 * it: the minted cat then sits on the cube's top, and the runestone (often
 * one that only moves runes along) is named on the facts face. Only
 * artifacts that can exist at `height` count. Null when there is none.
 */
export function pickArtifact<T extends { type: DigitalArtifactType }>(artifacts: readonly T[], height: number | null | undefined, network: string): T | null {
  const shown = artifactsShownAt(artifacts, height, network);
  if (!shown.length) return null;
  if (YIELDS_TO_INSCRIPTION.has(shown[0].type)) {
    const inscription = shown.find((a) => a.type === DigitalArtifactType.Inscription);
    if (inscription) return inscription;
  }
  return shown[0];
}

/** The fee rate in sat/vB: the summary's effective rate, else fee over vsize. */
export function feeRateOf(tx: FaceTx): number {
  return tx.rate ?? (tx.vsize > 0 ? tx.fee / tx.vsize : 0);
}

/** Sats as BTC with eight decimals, trailing zeros dropped (0.0125 BTC, 3 BTC). */
export function btc(sats: number): string {
  const s = (sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  return `${s} BTC`;
}

/** One row of a facts face: a label and its value. */
export interface FactRow {
  label: string;
  value: string;
  /** An amount's value in the reader's currency; null without a rate, absent where the row is no amount. */
  fiat?: string | null;
}

/** The facts face's rows, from the summary alone, without a row for a number that is none. `fiat` gives a sat amount in the reader's currency, null without a rate. */
export function factRows(tx: FaceTx, height: number | null | undefined, network: string, fiat: (sats: number) => string | null): FactRow[] {
  const rows: FactRow[] = [];
  // The backend's vsize is a quarter of the weight, so it can end in .25, .5 or .75.
  const vsize = Math.round(tx.vsize ?? NaN);
  // The formatters throw on anything but a whole amount, and an error here would stop the drawing of every cube.
  if (isSatAmount(tx.fee)) rows.push({ label: 'Fee', value: formatSatAmount(tx.fee), fiat: fiat(tx.fee) });
  if (isSatAmount(vsize)) rows.push({ label: 'Size', value: `${formatSats(vsize)}\u00a0vB` });
  if (isSatAmount(tx.value)) rows.push({ label: 'Value', value: btc(tx.value), fiat: fiat(tx.value) });
  const protocols = protocolsOf(tx.flags, height, network);
  if (protocols.length) rows.push({ label: 'Carries', value: protocols.join(', ') });
  return rows;
}

/** One side of a flow face: the share each input or output has of its side's total. */
export interface FlowSide {
  /** Each entry's value over the side's total, in input or output order; all equal when the total is 0. */
  shares: number[];
  /** How many entries there are, when more than `shares` holds. */
  count: number;
}

/**
 * The flow face's bars: inputs on the left, outputs on the right, each as its
 * share of its side, at most `max` per side (the rest merged into the last
 * bar, which then stands for "and N more").
 */
export function flowSides(inputs: readonly number[], outputs: readonly number[], max = 12): { inputs: FlowSide; outputs: FlowSide } {
  const side = (values: readonly number[]): FlowSide => {
    const kept = values.length > max ? [...values.slice(0, max - 1), values.slice(max - 1).reduce((a, b) => a + b, 0)] : [...values];
    const total = kept.reduce((a, b) => a + b, 0);
    const shares = total > 0 ? kept.map((v) => v / total) : kept.map(() => 1 / Math.max(1, kept.length));
    return { shares, count: values.length };
  };
  return { inputs: side(inputs), outputs: side(outputs) };
}

/**
 * The longest push of printable ASCII in a coinbase scriptSig (hex), at least
 * 8 characters: the message a miner wrote into it, or null when there is none.
 */
export function coinbaseMessage(scriptSigHex: string): string | null {
  const bytes = scriptSigHex.match(/../g)?.map((h) => parseInt(h, 16)) ?? [];
  let best: string | null = null;
  for (let i = 0; i < bytes.length;) {
    const op = bytes[i++];
    let len = 0;
    // OP_PUSHBYTES_1..75 carry their length in the opcode; OP_PUSHDATA1/2 in the next 1 or 2 bytes.
    if (op >= 0x01 && op <= 0x4b) len = op;
    else if (op === 0x4c) len = bytes[i++] ?? 0;
    else if (op === 0x4d) { len = (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8); i += 2; }
    else continue;
    const push = bytes.slice(i, i + len);
    i += len;
    if (push.length >= 8 && push.every((b) => b >= 0x20 && b <= 0x7e)) {
      const text = String.fromCharCode(...push);
      if (!best || text.length > best.length) best = text;
    }
  }
  return best;
}

/** A newspaper citation as the genesis coinbase writes one: "<paper> <dd/Mon/yyyy> <headline>". */
export interface NewspaperCitation {
  paper: string;
  date: string;
  headline: string;
}

/** Splits a coinbase message into a newspaper citation, or null when it is not one. */
export function newspaperCitation(message: string): NewspaperCitation | null {
  const m = /^(.+?) (\d{2}\/[A-Za-z]{3}\/\d{4}) (.+)$/.exec(message);
  return m ? { paper: m[1], date: m[2], headline: m[3] } : null;
}
