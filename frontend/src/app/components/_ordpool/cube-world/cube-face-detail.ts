import { createCatHash, DigitalArtifactsParserService, DigitalArtifactType, MooncatParser } from 'ordpool-parser';
import { Transaction } from '@interfaces/electrs.interface';
import { artifactArt } from './cube-face-artifact';
import { artifactsShownAt, pickArtifact } from './cube-face-content';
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

  load(txid: string, height: number | null, artifacts: boolean): Promise<FaceDetail> {
    return this.slot(async () => {
      const tx = await this.fetchTx(txid);
      const flow = {
        inputs: tx.vin.filter((v) => !v.is_coinbase).map((v) => v.prevout?.value ?? 0),
        outputs: tx.vout.map((v) => v.value),
      };
      if (!artifacts) return { flow, artifact: null, cat: null };
      const list = DigitalArtifactsParserService.parse(tx);
      const chosen = pickArtifact(list, height);
      const art = chosen ? await artifactArt(chosen, this.runeName) : null;
      const minted = artifactsShownAt(list, height).some((a) => a.type === DigitalArtifactType.Cat21);
      return { flow, artifact: art, cat: minted ? catPixels(tx) : null };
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
