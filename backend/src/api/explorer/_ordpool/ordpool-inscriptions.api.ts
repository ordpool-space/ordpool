import { InscriptionParserService, isImageContentType, isValidInscriptionId } from 'ordpool-parser';

import { Part, parsedContent, Reading } from '../../_ordpool/parsed-content';
import { isHidden } from './hidden-content';
import { $fetchTxByTxid } from './ordpool-tx-fetch.helper';
import { keepInscription, keptInscriptionBytes, KeptInscription, ServedInscription, serveInscription } from './served-inscription';

const INSCRIPTIONS: Reading<KeptInscription[]> = {
  kind: 'inscriptions',
  parse: (transaction) => InscriptionParserService.parse(transaction).map(keepInscription),
  bytes: (all) => all.reduce((sum, one) => sum + keptInscriptionBytes(one), 0),
};

const inscriptionAt = (index: number): Part<KeptInscription[], KeptInscription> =>
  ({ name: `${index}`, of: (all) => all[index], bytes: keptInscriptionBytes });

const FIRST_IMAGE: Part<KeptInscription[], KeptInscription> =
  { name: 'image', of: (all) => all.find((i) => isImageContentType(i.contentType)), bytes: keptInscriptionBytes };

/**
 * What the first step to an inscription leaves behind: the id of its delegate and
 * whether the delegating transaction is settled, nothing else, because the request may wait for the place to read that one;
 * or what `use` made of the inscription itself.
 *
 * ord reads only the FIRST delegate field; a malformed one means no
 * delegate, and a later field is never read (getDelegate(), mapping FLD-08).
 */
async function delegateOr<R>(inscription: ServedInscription, use: (inscription: ServedInscription) => R | Promise<R>): Promise<{ delegate: string, settled: boolean } | { delegate?: undefined, served: R }> {
  const delegate = inscription.getDelegate();
  return delegate ? { delegate, settled: inscription.settled } : { served: await use(inscription) };
}

/** The delegate's content is settled only when the transaction that names it is, too. */
const namedBy = (named: { settled: boolean }) => (inscription: ServedInscription): ServedInscription =>
  ({ ...inscription, settled: inscription.settled && named.settled });

const itself = (inscription: ServedInscription): ServedInscription => inscription;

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
   * `use` turns the inscription that is served into the answer. It is work of
   * its own (building a preview) and runs in the place the inscription was read
   * in (`content-reading.ts`).
   */
  public $getInscriptionOrDelegeate(inscriptionId: string): Promise<ServedInscription | undefined>;
  public $getInscriptionOrDelegeate<R>(inscriptionId: string, use: (inscription: ServedInscription) => R | Promise<R>): Promise<R | undefined>;
  public async $getInscriptionOrDelegeate(inscriptionId: string, use?: (inscription: ServedInscription) => unknown): Promise<unknown> {

    // HACK -- Ordpool: a non-hidden inscription can delegate to a hidden
    // target. The route gates only the requested id, so gate every resolved
    // id here (the requested one and the delegate hop) before decoding its
    // witness.
    if (isHidden(inscriptionId)) {
      return undefined;
    }

    const first = await this.$getInscriptionById(inscriptionId, (inscription) => delegateOr(inscription, use ?? itself), use !== undefined);
    // Asked again after every reading: it takes time and may have been started
    // by another request.
    if (!first || isHidden(inscriptionId)) {
      return undefined;
    }
    if (first.delegate === undefined) {
      return first.served;
    }

    if (isHidden(first.delegate)) {
      return undefined;
    }

    const served = await this.$getInscriptionById(first.delegate, (inscription) => (use ?? itself)(namedBy(first)(inscription)), use !== undefined);
    return isHidden(first.delegate) ? undefined : served;
  }

  private async $getInscriptionById<R>(inscriptionId: string, use: (inscription: ServedInscription) => R | Promise<R>, usesPlace: boolean): Promise<R | undefined> {

    if (!isValidInscriptionId(inscriptionId)) {
      throw new Error('Invalid inscription ID!');
    }

    const splitted = inscriptionId.split('i');
    const txId = splitted[0];
    const inscriptionIndex = parseInt(splitted[1]);

    return this.$read(txId, inscriptionAt(inscriptionIndex), use, usesPlace);
  }

  // Find the first image-bearing inscription in a tx. Used by the block-overview
  // atlas: the parser sets ordpool_inscription_image when ANY inscription in the tx
  // is an image, so a flat `<txid>i0` lookup hits the wrong index whenever the image
  // sits behind a JSON or text inscription in a batch reveal.
  public async $getFirstImageInscription(txid: string): Promise<ServedInscription | undefined> {

    const first = await this.$read(txid, FIRST_IMAGE, (image) => delegateOr(image, itself), false);
    if (!first) {
      return undefined;
    }

    if (first.delegate !== undefined) {
      // delegate ids are inscription-shaped (txid + iN); resolve via the same
      // one-hop path as direct content lookups
      const served = await this.$getInscriptionOrDelegeate(first.delegate);
      return served && namedBy(first)(served);
    }

    return first.served;
  }

  private $read<R>(txid: string, part: Part<KeptInscription[], KeptInscription>, use: (inscription: ServedInscription) => R | Promise<R>, usesPlace: boolean): Promise<R | undefined> {
    return parsedContent.get({ reading: INSCRIPTIONS, part, txid, fetchTx: $fetchTxByTxid, use: (kept, settled) => use(serveInscription(kept, settled)), usesPlace });
  }

}

export default new OrdpoolInscriptionsApi();
