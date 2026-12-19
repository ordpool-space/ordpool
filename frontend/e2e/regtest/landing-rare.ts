import { Network, rareSatInSentence, UtxoContentScanner } from 'ordpool-sdk';
import { regtestServiceUrls } from 'ordpool-sdk/e2e';

const urls = regtestServiceUrls();

/**
 * The scanner the page runs on regtest: stock ord for sats and inscriptions,
 * cat21-ord for cats, rare palindromes off as `contentScanFor` sets them, or on
 * for the lane cell whose build switches them on.
 */
function scannerFor(rarePalindromes: 'on' | 'off'): UtxoContentScanner {
  return new UtxoContentScanner({
    mempoolApiUrl: urls.electrs, cat21ApiUrl: '', ordApiUrl: urls.ordStock, cat21OrdApiUrl: urls.ord,
    contentScan: { network: Network.Regtest, rarePalindromes },
  });
}

/**
 * Every rare sat the scan names at `offset` of `outpoint`, each as a sentence
 * names it ("the uncommon sat from block 9", "the rare sat 30000100003 (...)"),
 * in the scan's order. Empty when that sat is plain. A seeded coin often opens
 * on a block's first sat, so a spec reads this from the index instead of
 * assuming either.
 */
export async function rareSatsAt(outpoint: string, offset = 0, rarePalindromes: 'on' | 'off' = 'off'): Promise<string[]> {
  const answer = await scannerFor(rarePalindromes).classify(outpoint);
  const rare = typeof answer === 'object' ? answer.assets?.rareSats ?? [] : [];
  return rare.filter((r) => r.offset === offset).map(rareSatInSentence);
}

/** The first rare sat the scan names at `offset` of `outpoint`, as a sentence names it, or null when that sat is plain. */
export async function rareSatAt(outpoint: string, offset = 0): Promise<string | null> {
  return (await rareSatsAt(outpoint, offset))[0] ?? null;
}
