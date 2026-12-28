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

/**
 * The type name the esplora server gives a script that Bitcoin Core calls
 * "nonstandard" (rbitcoin, classify_script in crates/rbitcoin-esplora/src/script_fields.rs).
 * It looks at fewer things than Core's Solver: at the first byte of an OP_RETURN,
 * not at what follows, and at the length of a public key, not at its first byte.
 */
function nameNonStandard(script: string): string {
  if (script === '') { return 'empty'; }
  if (script.startsWith('6a')) { return 'op_return'; }
  return /^(21.{66}|41.{130})ac$/.test(script) ? 'p2pk' : 'unknown';
}

/**
 * The transactions of a block from bitcoind, in one call that holds the outputs
 * they spend (`getblock` with verbosity 3). The scripts have the type names of
 * the esplora server, so every rule reads the same from both.
 */
async function readBlockFromCore(hash: string): Promise<IEsploraApi.Transaction[]> {
  const txs = await bitcoinCoreApi.$getTxsForBlock(hash);
  for (const out of txs.flatMap((tx) => [...tx.vin.map((vin) => vin.prevout), ...tx.vout])) {
    if (out?.scriptpubkey_type === 'nonstandard') { out.scriptpubkey_type = nameNonStandard(out.scriptpubkey); }
  }
  return txs;
}

/** What a program that compares or changes stored flags reads from the node and the machine it runs on. */
export const nodeSources = (blocks: BlockSource = 'esplora'): NodeSources => ({
  readTransactions: async (txids) => { await waitForServer(); return bitcoinApi.$getRawTransactions(txids); },
  readBlockTransactions: blocks === 'bitcoind' ? readBlockFromCore : async (hash) => { await waitForServer(); return bitcoinApi.$getTxsForBlock(hash); },
  freeBytes: async (place) => { const { bavail, bsize } = await fs.promises.statfs(place); return bavail * bsize; },
  now: () => new Date(),
});
