import { DigitalArtifactType, ParsedStamp, StampParserService } from 'ordpool-parser';

import { ownText, Part, parsedContent, Reading } from '../../_ordpool/parsed-content';
import { $fetchTxByTxid } from './ordpool-tx-fetch.helper';
import { Settled } from './served-inscription';

interface KeptStamp { contentType: string; data: Uint8Array }

/** The members of a `ParsedStamp` that `/stamp-content` reads. */
export type ServedStamp = Pick<ParsedStamp, 'contentType' | 'getDataRaw'> & Settled;

const STAMP: Reading<KeptStamp | undefined> = {
  kind: 'stamp',
  parse: (transaction) => {
    const parsed = StampParserService.parse(transaction);
    // StampParserService can also return ParsedSrc20/Src721/Src101 protocol
    // wrappers when the stamp's payload is one of those formats. Those don't
    // carry raw renderable bytes (their getDataRaw is the protocol payload,
    // not the underlying image), so we only accept ParsedStamp here.
    if (parsed?.type !== DigitalArtifactType.Stamp) {
      return undefined;
    }
    const stamp = parsed as ParsedStamp;
    return { contentType: ownText(stamp.contentType), data: Uint8Array.from(stamp.getDataRaw()) };
  },
  bytes: (stamp) => 500 + (stamp ? stamp.data.length + 2 * stamp.contentType.length : 0),
};
const THE_STAMP: Part<KeptStamp | undefined, KeptStamp> = { name: 'stamp', of: (stamp) => stamp, bytes: STAMP.bytes };

/**
 * Resolve a txid to its parsed stamp, if any.
 *
 * Stamps are tx-level (one stamp per tx), so the lookup is keyed by txid only —
 * no inscription-style index suffix. Returns undefined for txs that aren't
 * stamps and for txs that aren't on chain.
 *
 * No content-type filtering at this layer: the route serves whatever the stamp
 * carries (image/png, image/svg+xml, text/html, …). Same posture as
 * /content/<inscriptionId>: the consumer asked for this specific stamp, give
 * them the bytes.
 */
class OrdpoolStampsApi {

  public $getStamp(txid: string): Promise<ServedStamp | undefined> {
    return parsedContent.get({
      reading: STAMP, part: THE_STAMP, txid, fetchTx: $fetchTxByTxid, usesPlace: false,
      use: ({ contentType, data }, settled) => ({ settled, contentType, getDataRaw: () => data }),
    });
  }
}

export default new OrdpoolStampsApi();
