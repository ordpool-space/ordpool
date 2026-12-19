import { Network, rareSatInSentence, UtxoContentScanner } from 'ordpool-sdk';
import { regtestServiceUrls } from 'ordpool-sdk/e2e';

const urls = regtestServiceUrls();
/** The scanner the page runs on regtest: stock ord for sats and inscriptions, cat21-ord for cats, palindromes off (`contentScanFor`). */
const scanner = new UtxoContentScanner({
  mempoolApiUrl: urls.electrs, cat21ApiUrl: '', ordApiUrl: urls.ordStock, cat21OrdApiUrl: urls.ord,
  contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
});

/**
 * The rare sat at `offset` of `outpoint` as the scan names it and as a
 * sentence names it ("the uncommon sat from block 9"), or null when that sat
 * is plain. A seeded coin often opens on a block's first sat, so a spec reads
 * this from the index instead of assuming either.
 */
export async function rareSatAt(outpoint: string, offset = 0): Promise<string | null> {
  const answer = await scanner.classify(outpoint);
  const rare = typeof answer === 'object' ? answer.assets?.rareSats.find((r) => r.offset === offset) : undefined;
  return rare ? rareSatInSentence(rare) : null;
}
