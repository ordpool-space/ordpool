import * as fs from 'fs';

import { esploraReadiness } from '../../api/_ordpool/rbitcoin-readiness';
import bitcoinApi, { bitcoinCoreApi } from '../../api/bitcoin/bitcoin-api-factory';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { MarkSources } from './mark-run';

/** Who gives the transactions of a block: the esplora server or bitcoind. */
export const BLOCK_SOURCES = ['esplora', 'bitcoind'] as const;
export type BlockSource = typeof BLOCK_SOURCES[number];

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
export const nodeSources = (blocks: BlockSource = 'esplora'): NodeSources => ({
  readTransactions: async (txids) => { await waitForServer(); return bitcoinApi.$getRawTransactions(txids); },
  // bitcoind gives a block with the outputs it spends in one call (`getblock` with verbosity 3).
  readBlockTransactions: blocks === 'bitcoind' ? (hash) => bitcoinCoreApi.$getTxsForBlock(hash) : async (hash) => { await waitForServer(); return bitcoinApi.$getTxsForBlock(hash); },
  freeBytes: async (place) => { const { bavail, bsize } = await fs.promises.statfs(place); return bavail * bsize; },
  now: () => new Date(),
});
