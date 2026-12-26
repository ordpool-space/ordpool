import * as fs from 'fs';
import config from '../../../config';
import logger from '../../../logger';

/**
 * Normalises an inscription id or bare txid to its leading 64-hex txid.
 * Returns null when the input doesn't start with a txid.
 */
function leadingTxid(value: string): string | null {
  const match = value.toLowerCase().match(/^[0-9a-f]{64}/);
  return match ? match[0] : null;
}

/**
 * Pure membership check: is `inscriptionIdOrTxid` covered by `hidden`?
 *
 * Both sides are normalised to their leading txid, so one hidden entry
 * (`<txid>` or `<txid>i0`) matches every form the content routes accept:
 * `<txid>`, `<txid>i0`, `<txid>i37`, any letter case. The bare-txid form is
 * what the block-overview atlas requests (`/content/<txid>`), so txid-level
 * matching is required, not exact-id matching.
 */
export function isHiddenInscription(hidden: readonly string[], inscriptionIdOrTxid: string): boolean {
  const txid = leadingTxid(inscriptionIdOrTxid);
  if (txid === null) {
    return false;
  }
  return hidden.some((entry) => leadingTxid(entry) === txid);
}

/** A hidden-list entry: a txid, or an inscription id `<txid>i<n>`, any letter case. */
const HIDDEN_ENTRY = /^[0-9a-f]{64}(i\d+)?$/i;

/**
 * Positions of the entries that are not a txid or an inscription id. Such an
 * entry matches nothing, so whatever it was meant to hide stays visible.
 * Returns null when the list itself is not an array.
 */
export function invalidHiddenEntries(hidden: unknown): number[] | null {
  if (!Array.isArray(hidden)) {
    return null;
  }
  return hidden.flatMap((entry, index) => (typeof entry === 'string' && HIDDEN_ENTRY.test(entry) ? [] : [index]));
}

/**
 * Checks the configured hidden list once at boot and logs an error for every
 * entry that hides nothing. The log names the position only, never the value.
 */
export function checkHiddenList(hidden: unknown = config.HIDDEN?.INSCRIPTIONS): void {
  const invalid = invalidHiddenEntries(hidden);
  if (invalid === null) {
    logger.err('HIDDEN.INSCRIPTIONS is not a list; nothing is hidden', 'Ordpool');
    return;
  }
  for (const index of invalid) {
    logger.err(`HIDDEN.INSCRIPTIONS entry at position ${index} is not a txid or inscription id; it hides nothing`, 'Ordpool');
  }
}

/**
 * The hidden list of a file: one txid or inscription id per line, empty lines
 * and spaces around an id allowed. Returns the txids, or the number of the
 * first line that is neither.
 */
export function parseHiddenList(text: string): { txids: Set<string> } | { invalidLine: number } {
  const txids = new Set<string>();
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const entry = lines[n].trim();
    if (entry === '') { continue; }
    if (!HIDDEN_ENTRY.test(entry)) { return { invalidLine: n + 1 }; }
    txids.add(entry.slice(0, 64).toLowerCase());
  }
  return { txids };
}

/**
 * Reads the list from the file named by HIDDEN_LIST_FILE. The list lives only
 * on the server and is never committed. A list that cannot be read as a whole
 * is no list (undefined): the log says why, never what a line holds. Without a
 * file nothing is hidden, except in production, where the file is expected.
 */
function readHiddenList(): Set<string> | undefined {
  const file = process.env.HIDDEN_LIST_FILE;
  if (!file) {
    if (process.env.NODE_ENV !== 'production') { return new Set(); }
    logger.err('HIDDEN_LIST_FILE is not set; content is not served', 'Ordpool');
    return undefined;
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    logger.err(`The hidden list cannot be read (${(e as NodeJS.ErrnoException).code}); content is not served`, 'Ordpool');
    return undefined;
  }
  const list = parseHiddenList(text);
  if ('invalidLine' in list) {
    logger.err(`Line ${list.invalidLine} of the hidden list is not a txid or inscription id; content is not served`, 'Ordpool');
    return undefined;
  }
  return list.txids;
}

let fromFile: { txids: Set<string> | undefined } | undefined;

/** Reads the hidden list once; the file changes only with a restart. */
export function loadHiddenList(): void {
  fromFile = { txids: readHiddenList() };
}

function hiddenTxids(): Set<string> | undefined {
  if (!fromFile) { loadHiddenList(); }
  return fromFile?.txids;
}

/** Whether it is known what is hidden. Until it is, no content is served. */
export function isHiddenListKnown(): boolean {
  return hiddenTxids() !== undefined;
}

/**
 * Whether the inscription id / txid is hidden: by the list file, or by
 * HIDDEN.INSCRIPTIONS in the server's configuration. Everything counts as
 * hidden while the list is not known.
 */
export function isHidden(inscriptionIdOrTxid: string): boolean {
  const txids = hiddenTxids();
  if (!txids) { return true; }
  const txid = leadingTxid(inscriptionIdOrTxid);
  return (txid !== null && txids.has(txid)) || isHiddenInscription(config.HIDDEN.INSCRIPTIONS, inscriptionIdOrTxid);
}
