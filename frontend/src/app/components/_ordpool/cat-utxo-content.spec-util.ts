import { normalizeInscriptionId, type CatUtxoContent, type UtxoClassification } from 'ordpool-sdk';

/**
 * The `inspectCatUtxo` answer for a coin a scanner stub classifies with
 * `verdict`: what the real `UtxoContentScanner` reads from both ords for the
 * same coin. Clean is no asset; named inscriptions and cats sit at offset 0
 * of the coin, where the SDK's captured fixtures carry them; assets the scan
 * could not name reject, as an unreadable coin does.
 */
export function catUtxoContentOf(outpoint: string, verdict: UtxoClassification): CatUtxoContent {
  const verdictOnly = typeof verdict === 'string' ? verdict : verdict.verdict;
  const detail = typeof verdict === 'string' ? undefined : verdict.assets;
  if (verdictOnly === 'clean') {
    return { indexed: true, assets: [], runeNames: [], runeBalances: {} };
  }
  if (!detail) { throw new Error(`the assets on ${outpoint} could not be read`); }
  const satpoint = `${outpoint}:0`;
  return {
    indexed: true,
    assets: [
      ...detail.inscriptionIds.map((id) => ({ kind: 'inscription' as const, inscriptionId: normalizeInscriptionId(id), number: null, satpoint, sat: null })),
      ...detail.catIds.map((catId) => ({ kind: 'cat' as const, catId, number: null, satpoint, sat: null })),
    ],
    runeNames: [...detail.runeNames],
    runeBalances: detail.runeBalances ?? null,
  };
}
