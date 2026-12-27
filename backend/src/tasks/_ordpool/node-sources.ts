import * as fs from 'fs';

import { esploraReadiness } from '../../api/_ordpool/rbitcoin-readiness';
import bitcoinApi from '../../api/bitcoin/bitcoin-api-factory';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { MarkSources } from './mark-run';

export interface NodeSources extends Pick<MarkSources, 'freeBytes' | 'now'> {
  /** The transactions the node knows of these; the others are missing in the answer. */
  readTransactions(txids: string[]): Promise<IEsploraApi.Transaction[]>;
  /** Every transaction of a block of the best chain, with the outputs they spend. */
  readBlockTransactions(hash: string): Promise<IEsploraApi.Transaction[]>;
}

/** Only the backend service polls on a timer; without an answer the gate stays closed. */
async function waitForServer(): Promise<void> {
  const gate = esploraReadiness();
  await gate?.poll();
  if (gate && !gate.isReady()) { throw new Error(`the esplora server is not ready: ${gate.why()}`); }
}

/** What a program that compares or changes stored flags reads from the node and the machine it runs on. */
export const nodeSources = (): NodeSources => ({
  readTransactions: async (txids) => { await waitForServer(); return bitcoinApi.$getRawTransactions(txids); },
  readBlockTransactions: async (hash) => { await waitForServer(); return bitcoinApi.$getTxsForBlock(hash); },
  freeBytes: async (place) => { const { bavail, bsize } = await fs.promises.statfs(place); return bavail * bsize; },
  now: () => new Date(),
});
