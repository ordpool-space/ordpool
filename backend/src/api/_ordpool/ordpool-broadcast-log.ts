import { DigitalArtifactAnalyserService, InscriptionParserService } from 'ordpool-parser';

import DB from '../../database';
import logger from '../../logger';
import { esploraFetch } from './esplora-fetch';
import { withEsploraSlot } from './esplora-proxy-limits';

// HACK --- Ordpool: remember every transaction this API broadcast.
//
// Every transaction electrs accepts through `POST /api/tx` or
// `POST /api/txs/package` (the electrs proxy, electrs-proxy-middleware.ts) is
// recorded in `ordpool_broadcast_txs`, whichever site sent it, so statistics
// on what is sent through us (inscriptions from /inscribe, CAT-21 mints) can
// be built later. `/txs/test` is a dry run and records nothing; a transaction
// electrs refused records nothing.
//
// Stored: the txid, the time of first acceptance, the endpoint, the request's
// `Origin` header as it arrived (the sending site, or nothing for a non-browser
// caller), and what ordpool-parser reads from the transaction: the number of
// inscriptions in its envelopes and its ordpool flag bits (the same bits
// `Common.getTransactionFlags` stores for every block transaction: CAT-21
// mint, inscription mint, rune etch, ...). No IP address, no raw transaction.
//
// Recording never touches the broadcast: it starts after electrs answered and
// the answer went to the client, and a failure is logged, never thrown.

export type BroadcastEndpoint = 'tx' | 'package';

/** A transaction's traits as ordpool-parser reads them. */
export interface BroadcastTraits {
  inscriptionCount: number;
  ordpoolFlags: bigint;
}

const TXID = /^[0-9a-f]{64}$/;

/** The longest `Origin` stored; a real origin is far shorter. */
export const MAX_ORIGIN_LENGTH = 255;

/**
 * The txids electrs accepted, read from its answer.
 *
 * - `POST /tx`: a 200 whose body is the txid.
 * - `POST /txs/package`: a 200 whose body is bitcoind's `submitpackage`
 *   result (HTTP 200 whether or not the package went in). Each `tx-results`
 *   entry whose `error` is absent or null is in the mempool (newly accepted
 *   or already there); an entry with an `error` was refused, and a
 *   transaction bitcoind did not get to has no entry.
 *
 * Anything else (non-200, unparseable body) accepted nothing.
 */
export function acceptedTxids(endpoint: BroadcastEndpoint, status: number, body: string): string[] {
  if (status !== 200) { return []; }
  if (endpoint === 'tx') {
    const txid = body.trim();
    return TXID.test(txid) ? [txid] : [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const results = (parsed as { 'tx-results'?: unknown } | null)?.['tx-results'];
  if (!results || typeof results !== 'object') { return []; }
  const txids: string[] = [];
  for (const entry of Object.values(results as Record<string, unknown>)) {
    const { txid, error } = (entry ?? {}) as { txid?: unknown; error?: unknown };
    if (typeof txid === 'string' && TXID.test(txid) && (error === undefined || error === null)) {
      txids.push(txid);
    }
  }
  return txids;
}

/** Inscriptions and ordpool flags of an Esplora-shaped transaction. */
export async function traitsOf(tx: Parameters<typeof DigitalArtifactAnalyserService.analyseTransaction>[0]): Promise<BroadcastTraits> {
  return {
    inscriptionCount: InscriptionParserService.parse(tx).length,
    ordpoolFlags: await DigitalArtifactAnalyserService.analyseTransaction(tx, 0n),
  };
}

export interface BroadcastLogDeps {
  /** The Esplora-shaped transaction from the electrs that accepted it. */
  fetchTx: (txid: string) => Promise<Parameters<typeof DigitalArtifactAnalyserService.analyseTransaction>[0]>;
  /** Runs one parameterised statement. */
  query: (sql: string, params: unknown[]) => Promise<unknown>;
}

/** The electrs `GET /tx/<txid>` reader for an electrs base URL. */
export function electrsTxFetcher(electrsBaseUrl: string): BroadcastLogDeps['fetchTx'] {
  const base = electrsBaseUrl.replace(/\/+$/, '');
  // Each read holds a slot of the shared Esplora limiter, class broadcast,
  // counted as one client: the log reads one transaction at a time anyway.
  return async (txid) => {
    const res = await withEsploraSlot('broadcast', 'broadcast-log', () => esploraFetch(`${base}/tx/${txid}`));
    if (!res.ok) { throw new Error(`electrs /tx/${txid} answered ${res.status}`); }
    return res.json();
  };
}

const INSERT_SQL =
  'INSERT INTO ordpool_broadcast_txs (txid, first_accepted_at, endpoint, origin, inscription_count, ordpool_flags) ' +
  'VALUES (?, UTC_TIMESTAMP(), ?, ?, ?, ?) ' +
  // The first acceptance wins: a second send of the same transaction keeps
  // the row as it was.
  'ON DUPLICATE KEY UPDATE txid = txid';

/**
 * Record the accepted transactions. Traits a transaction cannot be read for
 * are stored as NULL (unknown), never guessed. Resolves in every case.
 */
export async function recordBroadcast(
  deps: BroadcastLogDeps,
  endpoint: BroadcastEndpoint,
  origin: string | undefined,
  txids: string[],
): Promise<void> {
  const storedOrigin = origin === undefined || origin === '' ? null : origin.slice(0, MAX_ORIGIN_LENGTH);
  for (const txid of txids) {
    let traits: BroadcastTraits | null = null;
    try {
      traits = await traitsOf(await deps.fetchTx(txid));
    } catch (e) {
      logger.warn(`broadcast log: traits of ${txid} unknown: ${e instanceof Error ? e.message : e}`, 'Ordpool');
    }
    try {
      await deps.query(INSERT_SQL, [
        txid,
        endpoint,
        storedOrigin,
        traits ? traits.inscriptionCount : null,
        traits ? traits.ordpoolFlags.toString() : null,
      ]);
    } catch (e) {
      logger.err(`broadcast log: could not record ${txid}: ${e instanceof Error ? e.message : e}`, 'Ordpool');
    }
  }
}

/** The production dependencies: electrs at `electrsBaseUrl`, the backend's database. */
export function broadcastLogDeps(electrsBaseUrl: string): BroadcastLogDeps {
  return {
    fetchTx: electrsTxFetcher(electrsBaseUrl),
    query: (sql, params) => DB.query(sql, params),
  };
}
