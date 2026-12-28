import { normalizeInscriptionId, type CatUtxoContent, type UtxoClassification } from 'ordpool-sdk';

/**
 * The `inspectCatUtxo` answer for a coin a scanner stub classifies with
 * `verdict`: what the real `UtxoContentScanner` reads from both ords for the
 * same coin. Clean is no asset; named cats sit at offset 0 of the coin, where
 * the SDK's captured fixtures carry them; named inscriptions sit
 * `INSCRIPTION_OFFSET` sats in, off the sat a new inscription or cat goes
 * onto, so they leave with the coin and the funding notice names them; assets
 * the scan could not name reject, as an unreadable coin does. The coin is
 * unspent, as electrs answers for a coin a wallet can still spend.
 */
/** Where a named inscription sits in a scanned coin: off its first sat. */
export const INSCRIPTION_OFFSET = 1000;

export function catUtxoContentOf(outpoint: string, verdict: UtxoClassification): CatUtxoContent {
  const verdictOnly = typeof verdict === 'string' ? verdict : verdict.verdict;
  const detail = typeof verdict === 'string' ? undefined : verdict.assets;
  if (verdictOnly === 'clean') {
    return { indexed: true, spent: false, assets: [], runeNames: [], runeBalances: {}, rareSats: [], moreRareSats: false };
  }
  if (!detail) { throw new Error(`the assets on ${outpoint} could not be read`); }
  const catSatpoint = `${outpoint}:0`;
  const inscriptionSatpoint = `${outpoint}:${INSCRIPTION_OFFSET}`;
  return {
    indexed: true,
    spent: false,
    assets: [
      ...detail.inscriptionIds.map((id) => ({ kind: 'inscription' as const, inscriptionId: normalizeInscriptionId(id), number: null, satpoint: inscriptionSatpoint, sat: null })),
      ...detail.catIds.map((catId) => ({ kind: 'cat' as const, catId, number: null, satpoint: catSatpoint, sat: null })),
    ],
    runeNames: [...detail.runeNames],
    runeBalances: detail.runeBalances ?? null,
    rareSats: [...detail.rareSats],
    moreRareSats: detail.moreRareSats,
  };
}
