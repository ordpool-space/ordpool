import { Network, rareSatGroupInSentence, UtxoContentScanner } from 'ordpool-sdk';
import { regtestServiceUrls } from 'ordpool-sdk/e2e';

const urls = regtestServiceUrls();

/**
 * The scanner the page runs on regtest: stock ord for sats and inscriptions,
 * cat21-ord for cats, rare palindromes off as `contentScanFor` sets them, or on
 * for the lane cell whose build switches them on. rbitcoin is read through the
 * fees stub, which answers it under /api as api.ordpool.space does.
 */
function scannerFor(rarePalindromes: 'on' | 'off'): UtxoContentScanner {
  return new UtxoContentScanner({
    mempoolApiUrl: urls.feesStub, cat21ApiUrl: '', ordApiUrl: urls.ordStock, cat21OrdApiUrl: urls.ord,
    contentScan: { network: Network.Regtest, rarePalindromes },
  });
}

/**
 * The sat at `offset` of `outpoint` as a sentence names it when the scan calls
 * it rare: one sat, named once with every kind the scan lists for it ("the
 * uncommon sat from block 9", "the rare sat 30000100003 (Paliblock
 * palindrome, 3D palindrome)"). Null when that sat is plain. A seeded coin
 * often opens on a block's first sat, so a spec reads this from the index
 * instead of assuming either.
 */
export async function rareSatAt(outpoint: string, offset = 0, rarePalindromes: 'on' | 'off' = 'off'): Promise<string | null> {
  const answer = await scannerFor(rarePalindromes).classify(outpoint);
  const entries = (typeof answer === 'object' ? answer.assets?.rareSats ?? [] : []).filter((r) => r.offset === offset);
  return entries.length > 0 ? rareSatGroupInSentence(entries) : null;
}
