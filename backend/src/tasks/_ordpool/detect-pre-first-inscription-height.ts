/**
 * ONE-OFF DETECTION SCAN -- read-only, writes NOTHING, wired into no task.
 *
 * Mapping X-15 (ord-envelope): ord indexes no inscription below its chain's
 * `first_inscription_height`, 767430 on mainnet (ordinals/ord 0.27.0,
 * src/chain.rs:46-54; src/index/updater.rs:434-435). ordpool's parser checks no
 * height, so a valid envelope in a block between Taproot activation (709632)
 * and 767429 would get an inscription flag, a viewer and `/content` here while
 * ord knows no such inscription. Whether any exists on mainnet is unknown; this
 * scan answers it, and the maintainer decides what follows.
 *
 * It fetches each block over Bitcoin RPC (verbosity 2, the shape the indexer
 * reads) and runs every transaction through InscriptionParserService.parse.
 * It reads only: no database, no file, no write of any kind. Progress goes to
 * the backend logger; the result is ONE line on stdout, `x15-scan-result `
 * followed by JSON ({ start, end, scanned, found: [...] }), for the operator
 * to redirect. DELAY_MS pauses between blocks so the scan yields to the live
 * indexer on the same bitcoind.
 *
 * Running it against production RPC is the maintainer's call. Check it first
 * on 767430, the positive control (ord's first inscriptions are there), then
 * run the range, from the deployed backend's directory so it reads the
 * backend's own RPC settings:
 *   START=767430 END=767430 DELAY_MS=0 node dist/tasks/_ordpool/detect-pre-first-inscription-height.js
 *   START=709632 END=767429 DELAY_MS=200 node dist/tasks/_ordpool/detect-pre-first-inscription-height.js
 * START, END and DELAY_MS are required, never defaulted.
 */
import { convertVerboseBlockToSimplePlus, InscriptionParserService, TransactionSimplePlus } from 'ordpool-parser';

import bitcoinCore from '../../api/bitcoin/bitcoin-client';
import logger from '../../logger';
import { runHeightRangeScan } from './height-range-cli';

export interface FoundInscription {
  height: number;
  inscriptionId: string;
  contentType: string | undefined;
}

/** Every inscription the parser finds in a block's transactions. */
export function findInscriptions(height: number, transactions: TransactionSimplePlus[]): FoundInscription[] {
  const found: FoundInscription[] = [];
  for (const tx of transactions) {
    if (!tx.vin?.some((vin) => vin.witness?.length)) continue;
    for (const inscription of InscriptionParserService.parse(tx)) {
      found.push({ height, inscriptionId: inscription.inscriptionId, contentType: inscription.contentType });
    }
  }
  return found;
}

export async function scan(startHeight: number, endHeight: number, delayMs: number): Promise<FoundInscription[]> {
  const all: FoundInscription[] = [];
  const t0 = Date.now();
  for (let height = startHeight; height <= endHeight; height++) {
    if (delayMs > 0 && height > startHeight) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const hash: string = await bitcoinCore.getBlockHash(height);
    const block = await bitcoinCore.getBlock(hash, 2);
    const found = findInscriptions(height, convertVerboseBlockToSimplePlus(block));
    for (const f of found) {
      logger.info(`x15-scan: #${f.height} ${f.inscriptionId} ${f.contentType ?? '(no content type)'}`, 'Ordpool');
    }
    all.push(...found);
    const scanned = height - startHeight + 1;
    if (scanned % 500 === 0) {
      const perBlockMs = (Date.now() - t0) / scanned;
      logger.info(`x15-scan: scanned ${scanned}, found ${all.length}, ${perBlockMs.toFixed(1)}ms/block, ~${(perBlockMs * (endHeight - height) / 60000).toFixed(0)}min left`, 'Ordpool');
    }
  }
  logger.info(`x15-scan: DONE ${startHeight}..${endHeight}: ${all.length} inscriptions in ${new Set(all.map((f) => f.height)).size} blocks, ${((Date.now() - t0) / 60000).toFixed(1)}min`, 'Ordpool');
  // eslint-disable-next-line no-console
  console.log('x15-scan-result ' + JSON.stringify({ start: startHeight, end: endHeight, scanned: endHeight - startHeight + 1, found: all }));
  return all;
}

if (require.main === module) {
  const delayMs = Number(process.env.DELAY_MS);
  if (process.env.DELAY_MS === undefined || !Number.isInteger(delayMs) || delayMs < 0) {
    // eslint-disable-next-line no-console
    console.error('Usage: START=<height> END=<height> DELAY_MS=<ms between blocks> node detect-pre-first-inscription-height.js');
    process.exit(1);
  }
  runHeightRangeScan('x15-scan', 'START=<height> END=<height> DELAY_MS=<ms> node detect-pre-first-inscription-height.js', (start, end) => scan(start, end, delayMs));
}
