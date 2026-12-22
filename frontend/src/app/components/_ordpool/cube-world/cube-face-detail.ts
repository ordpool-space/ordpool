import { createCatHash, DigitalArtifact, DigitalArtifactsParserService, DigitalArtifactType, MooncatParser, ParsedInscription } from 'ordpool-parser';
import { renderInscriptionViaBackend } from '@components/_ordpool/digital-artifact-viewer/render-inscription-via-backend';
import { Transaction } from '@interfaces/electrs.interface';
import { artifactArt } from './cube-face-artifact';
import { artifactsShownAt, coinbaseMessage, newspaperCitation, pickArtifact } from './cube-face-content';
import { ArtifactArt } from './cube-face-painter';
import { FaceDetail } from './cube-faces';

/** At most this many full transactions load at once, so walking past many cubes does not flood the API. */
const PARALLEL = 2;

/**
 * Loads what a cube's faces draw of its full transaction: the flow of
 * values, the artifact the parser lists first (a minted cat giving way to an
 * inscription), and the minted cat's pixels for the figure on top. Only
 * artifacts that can exist at the block's height count.
 */
export class CubeFaceDetailLoader {
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly fetchTx: (txid: string) => Promise<Transaction>,
    private readonly runeName: (block: bigint, tx: number) => Promise<string | null>,
  ) {}

  load(txid: string, height: number | null, network: string, artifacts: boolean): Promise<FaceDetail> {
    return this.slot(async () => {
      const tx = await this.fetchTx(txid);
      const flow = {
        inputs: tx.vin.filter((v) => !v.is_coinbase).map((v) => v.prevout?.value ?? 0),
        outputs: tx.vout.map((v) => v.value),
      };
      const paper = genesisNewspaper(tx);
      if (paper) return { flow, artifact: paper, page: null, cat: null };
      if (!artifacts) return { flow, artifact: null, page: null, cat: null };
      const list = DigitalArtifactsParserService.parse(tx);
      const chosen = pickArtifact(list, height, network);
      const art = chosen ? await artifactArt(chosen, this.runeName) : null;
      const minted = artifactsShownAt(list, height, network).some((a) => a.type === DigitalArtifactType.Cat21);
      return { flow, artifact: art, page: chosen ? livePage(chosen) : null, cat: minted ? catPixels(tx) : null };
    });
  }

  private slot<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.running++;
        job().then(resolve, reject).finally(() => {
          this.running--;
          this.queue.shift()?.();
        });
      };
      if (this.running < PARALLEL) run();
      else this.queue.push(run);
    });
  }
}

/** The preview page of an inscription a browser has to render (the rule of the inscription viewer), or null. */
export function livePage(artifact: DigitalArtifact): string | null {
  if (artifact.type !== DigitalArtifactType.Inscription) return null;
  const { contentType, inscriptionId } = artifact as ParsedInscription;
  return renderInscriptionViaBackend(contentType) ? `/preview/${inscriptionId}` : null;
}

/**
 * The pixels of the cat `tx` mints, as cat21.space draws it: from the hash of
 * its txid and block hash at its fee rate; a transaction not yet mined has no
 * block hash, so it shows the placeholder cat until it is.
 */
export function catPixels(tx: Transaction): ReadonlyArray<ReadonlyArray<string | null>> {
  const blockId = tx.status?.block_hash;
  if (!blockId) return MooncatParser.parsePlaceholder().catData;
  const feeRate = tx.fee / (tx.weight / 4);
  return MooncatParser.parse(createCatHash(tx.txid, blockId), feeRate).catData;
}

/**
 * The genesis block's coinbase as a newspaper front page: its message cites
 * the paper of the day it was mined, and its cube shows a page of our own
 * drawing with that date and headline. Null for every other transaction.
 */
export function genesisNewspaper(tx: Transaction): ArtifactArt | null {
  const input = tx.vin[0];
  if (tx.status?.block_height !== 0 || !input?.is_coinbase) return null;
  const message = coinbaseMessage(input.scriptsig ?? '');
  const citation = message ? newspaperCitation(message) : null;
  return citation && message ? { kind: 'newspaper', date: citation.date, headline: citation.headline, quote: message } : null;
}
