import { AtomicalFile, AtomicalParserService, isImageContentType } from 'ordpool-parser';

import { ownText, Part, parsedContent, Reading } from '../../_ordpool/parsed-content';
import { $fetchTxByTxid } from './ordpool-tx-fetch.helper';
import { Settled } from './served-inscription';

type KeptFile = Pick<AtomicalFile, 'contentType' | 'data'>;

/** The members of an `AtomicalFile` that `/atomical-content` reads. */
export type ServedAtomicalFile = KeptFile & Settled;

const FIRST_IMAGE_FILE: Reading<KeptFile | undefined> = {
  kind: 'atomical',
  parse: (transaction) => {
    const file = AtomicalParserService.parse(transaction)?.getFiles().find((f) => isImageContentType(f.contentType));
    return file && { contentType: ownText(file.contentType), data: Uint8Array.from(file.data) };
  },
  bytes: (file) => 500 + (file ? file.data.length + 2 * file.contentType.length : 0),
};
const THE_FILE: Part<KeptFile | undefined, KeptFile> = { name: 'file', of: (file) => file, bytes: FIRST_IMAGE_FILE.bytes };

/**
 * Atomicals carry their CBOR-decoded files as a list. The atlas / preview
 * consumers need a single renderable image, so we expose a "first image" API
 * that mirrors $getFirstImageInscription on the inscriptions side.
 *
 * The list of files is set by the operation type (NFT/FT/DFT/DAT/etc.) — see
 * the Atomicals parser for the details. We don't filter on operation here;
 * any file with an image MIME counts.
 */
class OrdpoolAtomicalsApi {

  public $getFirstAtomicalImage(txid: string): Promise<ServedAtomicalFile | undefined> {
    return parsedContent.get({ reading: FIRST_IMAGE_FILE, part: THE_FILE, txid, fetchTx: $fetchTxByTxid, use: (file, settled) => ({ ...file, settled }), usesPlace: false });
  }
}

export default new OrdpoolAtomicalsApi();
