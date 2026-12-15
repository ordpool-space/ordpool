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

/**
 * Returns true if the inscription id / txid is on the server-configured
 * hidden list. The list lives only in the server's (gitignored)
 * mempool-config.json under HIDDEN.INSCRIPTIONS and is never committed.
 */
export function isHidden(inscriptionIdOrTxid: string): boolean {
  return isHiddenInscription(config.HIDDEN.INSCRIPTIONS, inscriptionIdOrTxid);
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
