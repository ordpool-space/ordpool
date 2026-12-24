import { InscriptionParserService, isImageContentType, isValidInscriptionId, ParsedInscription } from 'ordpool-parser';

import { contentReader } from '../../_ordpool/content-reading';
import { isHidden } from './hidden-content';
import { $fetchTxByTxid } from './ordpool-tx-fetch.helper';

/**
 * What the reading of an inscription leaves behind: the id of its delegate and
 * nothing else, because the request may wait for the place to read that one;
 * or what `use` made of the inscription itself.
 *
 * ord reads only the FIRST delegate field; a malformed one means no
 * delegate, and a later field is never read (getDelegate(), mapping FLD-08).
 */
async function delegateOr<R>(inscription: ParsedInscription, use: (inscription: ParsedInscription) => R | Promise<R>): Promise<{ delegate: string } | { delegate?: undefined, served: R }> {
  const delegate = inscription.getDelegate();
  return delegate ? { delegate } : { served: await use(inscription) };
}

class OrdpoolInscriptionsApi {

  /**
   * Resolves an inscription and, if it delegates, the target it delegates to.
   *
   * ord follows EXACTLY ONE hop. `content`, `preview` and
   * `effective_content_type` all read
   * `if let Some(delegate) = inscription.delegate() { inscription = get(delegate) }`
   * with no loop (cat21-ord src/subcommand/server.rs and server/r.rs, and
   * src/index.rs for the effective type). A delegate whose target delegates
   * again therefore resolves to that target's OWN body for ord, which for a
   * body-less delegate means no content at all. Following the chain further
   * would serve content ord does not serve.
   *
   * `use` turns the inscription that is served into the answer, in the place
   * it was read in (`content-reading.ts`).
   */
  public $getInscriptionOrDelegeate(inscriptionId: string): Promise<ParsedInscription | undefined>;
  public $getInscriptionOrDelegeate<R>(inscriptionId: string, use: (inscription: ParsedInscription) => R | Promise<R>): Promise<R | undefined>;
  public async $getInscriptionOrDelegeate(inscriptionId: string, use: (inscription: ParsedInscription) => unknown = (i) => i): Promise<unknown> {

    // HACK -- Ordpool: a non-hidden inscription can delegate to a hidden
    // target. The route gates only the requested id, so gate every resolved
    // id here (the requested one and the delegate hop) before decoding its
    // witness.
    if (isHidden(inscriptionId)) {
      return undefined;
    }

    const first = await this.$getInscriptionById(inscriptionId, (inscription) => delegateOr(inscription, use));
    if (!first) {
      return undefined;
    }
    if (first.delegate === undefined) {
      return first.served;
    }

    if (isHidden(first.delegate)) {
      return undefined;
    }

    return this.$getInscriptionById(first.delegate, use);
  }

  private async $getInscriptionById<R>(inscriptionId: string, use: (inscription: ParsedInscription) => R | Promise<R>): Promise<R | undefined> {

    if (!isValidInscriptionId(inscriptionId)) {
      throw new Error('Invalid inscription ID!');
    }

    const splitted = inscriptionId.split('i');
    const txId = splitted[0];
    const inscriptionIndex = parseInt(splitted[1]);

    return this.$readTxInscriptions(txId, (inscriptions) => {
      const inscription = inscriptions[inscriptionIndex];
      return inscription && use(inscription);
    });
  }

  // Find the first image-bearing inscription in a tx. Used by the block-overview
  // atlas: the parser sets ordpool_inscription_image when ANY inscription in the tx
  // is an image, so a flat `<txid>i0` lookup hits the wrong index whenever the image
  // sits behind a JSON or text inscription in a batch reveal.
  public async $getFirstImageInscription(txid: string): Promise<ParsedInscription | undefined> {

    const first = await this.$readTxInscriptions(txid, (inscriptions) => {
      const image = inscriptions.find((i) => isImageContentType(i.contentType));
      return image && delegateOr(image, (i) => i);
    });
    if (!first) {
      return undefined;
    }

    if (first.delegate !== undefined) {
      // delegate ids are inscription-shaped (txid + iN); resolve via the same
      // one-hop path as direct content lookups
      return this.$getInscriptionOrDelegeate(first.delegate);
    }

    return first.served;
  }

  private $readTxInscriptions<R>(txId: string, use: (inscriptions: ParsedInscription[]) => R | Promise<R>): Promise<R | undefined> {
    return contentReader.read(() => $fetchTxByTxid(txId), (transaction) => use(InscriptionParserService.parse(transaction)));
  }

}

export default new OrdpoolInscriptionsApi();
