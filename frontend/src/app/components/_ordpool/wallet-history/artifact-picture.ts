import { hex as hexCoder } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { Cat21ParserService, InscriptionParserService, MooncatParser } from 'ordpool-parser';

/** What stands in the picture square. `null`: nothing that can be shown there. */
export type ArtifactPicture = { kind: 'image'; src: string } | { kind: 'text'; text: string } | null;

/** Shown through `<img>`, where neither a script nor a link of an SVG runs. */
const IMAGES = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/;
const TEXTS = /^(text\/plain|application\/json|text\/css|text\/yaml|text\/csv)$/;
/** More than the square can show. */
const MAX_TEXT = 400;

const svgImage = (svg: string): ArtifactPicture => ({ kind: 'image', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });

/** The parser's own drawing of a cat whose transaction is in no block. */
export function sleepingCat(): ArtifactPicture {
  return svgImage(MooncatParser.parseAndGenerateSvg(null, 0).svg);
}

/** A cat as the parser draws it from its transaction. */
export function catPicture(tx: Parameters<typeof Cat21ParserService.parse>[0]): ArtifactPicture {
  const cat = Cat21ParserService.parse(tx);
  return cat && svgImage(cat.getImage());
}

/** The first inscription of a transaction, read from its witness: nothing is fetched. */
export async function inscriptionPicture(tx: { txid: string; vin: { witness?: string[] }[] }): Promise<ArtifactPicture> {
  const [first] = InscriptionParserService.parse(tx);
  const type = first?.contentType?.toLowerCase().split(';')[0].trim();
  if (!first || !type) { return null; }
  try {
    if (IMAGES.test(type)) { return { kind: 'image', src: `data:${type};base64,${await first.getData()}` }; }
    if (TEXTS.test(type)) { return { kind: 'text', text: (await first.getContent()).slice(0, MAX_TEXT) }; }
  } catch (err) {
    // A body that does not decompress: ordinals.com shows no content for it either.
    console.warn('[wallet history] the content of an inscription cannot be decoded:', err);
  }
  return null;
}

/** A signed transaction with the fields the parser reads. */
export function parsedTransaction(txid: string, signed: string): { txid: string; vin: { witness: string[] }[] } {
  const tx = Transaction.fromRaw(hexCoder.decode(signed), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true });
  return { txid, vin: Array.from({ length: tx.inputsLength }, (_, i) => ({ witness: (tx.getInput(i).finalScriptWitness ?? []).map((w) => hexCoder.encode(w)) })) };
}
