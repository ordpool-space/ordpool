import { bytesToDataUri, bytesToUnicodeString, getDecodedContent, ParsedInscription } from 'ordpool-parser';
import { ownText } from '../../_ordpool/parsed-content';

/** Whether every transaction the content was read from is deep enough in the chain that it stays what it is. */
export interface Settled { settled: boolean }

/** What the content routes need of an inscription, in memory of its own (`parsed-content.ts`). */
export interface KeptInscription {
  inscriptionId: string;
  contentType: string | undefined;
  contentEncoding: string | undefined;
  delegate: string | undefined;
  hasBody: boolean;
  body: Uint8Array;
}

/** Memory of a `KeptInscription` besides its body and its two free texts: the object, the ids and the empty buffer. */
const KEPT_INSCRIPTION_BYTES = 500;

export function keepInscription(inscription: ParsedInscription): KeptInscription {
  const contentEncoding = inscription.getContentEncoding();
  const delegate = inscription.getDelegate();
  return {
    inscriptionId: ownText(`${inscription.inscriptionId}`),
    contentType: inscription.contentType === undefined ? undefined : ownText(inscription.contentType),
    contentEncoding: contentEncoding === undefined ? undefined : ownText(contentEncoding),
    delegate: delegate ? ownText(delegate) : undefined,
    hasBody: inscription.hasBody,
    body: Uint8Array.from(inscription.getDataRaw()),
  };
}

export function keptInscriptionBytes(kept: KeptInscription): number {
  return KEPT_INSCRIPTION_BYTES + kept.body.length + 2 * ((kept.contentType?.length ?? 0) + (kept.contentEncoding?.length ?? 0));
}

/** The members of a `ParsedInscription` that the content routes and the parser's preview read. */
export type ServedInscription = Pick<ParsedInscription,
  'inscriptionId' | 'contentType' | 'hasBody' | 'contentSize' | 'getContentEncoding' | 'getDelegate' | 'getDataRaw' | 'getContent' | 'getDataUri'> & Settled;

/** A kept inscription for one request. The decoded body lives as long as this object, never with the kept one. */
export function serveInscription(kept: KeptInscription, settled: boolean): ServedInscription {
  let decoded: Promise<Uint8Array> | undefined;
  const decode = (): Promise<Uint8Array> => decoded ??= getDecodedContent(kept.contentEncoding, kept.body);
  return {
    settled,
    inscriptionId: kept.inscriptionId,
    contentType: kept.contentType,
    hasBody: kept.hasBody,
    contentSize: kept.body.length,
    getContentEncoding: () => kept.contentEncoding,
    getDelegate: () => kept.delegate,
    getDataRaw: () => kept.body,
    getContent: async () => bytesToUnicodeString(await decode()),
    getDataUri: async () => bytesToDataUri(await decode(), kept.contentType as string),
  };
}
