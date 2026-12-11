// HACK -- Ordpool: backpressure for the public Esplora proxy
// (`electrs-proxy-middleware.ts`). Without it every visitor request became one
// upstream request, with no ceiling and no deadline, and the upstream (electrs,
// later rbitcoin) waited as long as it took. Each route class gets its own
// number of concurrent upstream requests; a request beyond that is answered
// 503 with Retry-After at once instead of queueing. The backend's own Esplora
// calls (`esplora-api.ts`, the OTS poller) do not pass the proxy and are not
// counted here, so visitor traffic can never take their share: the upstream's
// own concurrency limit has to sit above the sum below plus what the backend
// itself needs.

export type EsploraRouteClass = 'address' | 'tx' | 'block' | 'broadcast';

/**
 * Concurrent upstream requests per route class. Addresses are the expensive
 * class (a scripthash join each), transactions and blocks are point reads,
 * broadcasts are rare and must not be crowded out by reads.
 */
export const ESPLORA_PROXY_CONCURRENCY: Readonly<Record<EsploraRouteClass, number>> = {
  address: 8,
  tx: 32,
  block: 16,
  broadcast: 8,
};

/** Seconds a refused client is asked to wait (`Retry-After`). */
export const ESPLORA_PROXY_RETRY_AFTER_S = 5;

/** Deadline for one upstream request; past it the client gets 504 (or a cut stream). */
export const ESPLORA_UPSTREAM_TIMEOUT_MS = 15_000;

/** Largest `limit` the proxy passes on: 100 on /txs and /txs/chain (the paging UI's largest page), 1000 on /txs/summary. */
export const MAX_HISTORY_LIMIT = 100;
export const MAX_SUMMARY_LIMIT = 1000;

/** Most txids one `/txs/outspends` may ask for; ordpool.space sends batches of 50 (`transactions-list.component.ts`). */
export const MAX_OUTSPENDS_TXIDS = 50;

/** The route class of a public Esplora request (`reqPath` mount-stripped, no query). */
export function esploraRouteClass(method: string, reqPath: string): EsploraRouteClass {
  if (method === 'POST') { return 'broadcast'; }
  if (reqPath.startsWith('/address') || reqPath.startsWith('/scripthash/')) { return 'address'; }
  if (reqPath.startsWith('/block')) { return 'block'; }
  return 'tx';
}

/** Counts in-flight upstream requests per class against ESPLORA_PROXY_CONCURRENCY. */
export class EsploraProxyLimiter {
  private readonly inflight: Record<EsploraRouteClass, number> = { address: 0, tx: 0, block: 0, broadcast: 0 };

  constructor(private readonly limits: Readonly<Record<EsploraRouteClass, number>> = ESPLORA_PROXY_CONCURRENCY) {}

  /** Take a slot for `cls`, or return null when the class is full. The returned release frees it once, however often it is called. */
  acquire(cls: EsploraRouteClass): (() => void) | null {
    if (this.inflight[cls] >= this.limits[cls]) { return null; }
    this.inflight[cls]++;
    let released = false;
    return () => {
      if (released) { return; }
      released = true;
      this.inflight[cls]--;
    };
  }

  /** In-flight count for `cls` (tests, diagnostics). */
  count(cls: EsploraRouteClass): number {
    return this.inflight[cls];
  }
}
