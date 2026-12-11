import { NextFunction, Request, Response } from 'express';

// HACK --- Ordpool: cache-policy middleware — our "nginx expires" layer.
//
// mempool runs a self-hosted nginx tier that stamps `Cache-Control`/`expires`
// per endpoint and caches in nginx `proxy_cache`. We don't run nginx: the
// Cloudflare Tunnel forwards straight to this Node process, and the Cloudflare
// edge is our proxy_cache. But Cloudflare only caches a path when a Cache Rule
// marks it eligible AND the origin sends a cacheable `Cache-Control`. Upstream's
// handlers send at most `Cache-control: public` + an `Expires` date (no
// max-age), and several endpoints send nothing — so the edge treats them all as
// DYNAMIC. This middleware supplies the missing directive.
//
// It stamps `Cache-Control: public, max-age=<browser>, s-maxage=<edge>` on an
// allowlist of read-only GET endpoints. `s-maxage` drives the Cloudflare edge
// TTL (with a respect-origin Cache Rule); `max-age` is the shorter browser TTL,
// so humans stay fresher than the shared edge copy. Values are adopted from
// mempool's own live prod headers and their nginx proxy_cache tiers, adapted to
// our lower scale (we widen the 1s fee/tip client TTL so the edge actually
// collapses crawler bursts). See cloudflare/CACHING.md §0.
//
// The header is set inside a `res.writeHead` hook so it wins over whatever the
// upstream handler already set, WITHOUT editing any upstream route file — zero
// merge surface. Only 2xx and 304 responses are stamped (a transient 5xx must not get
// pinned at the edge); non-GET, non-allowlisted paths are passed through
// untouched, so `POST /api/tx`, the WebSocket, and address/tx lookups stay
// DYNAMIC by construction.

export interface CachePolicy {
  /** Cloudflare edge TTL in seconds (via s-maxage). */
  edge: number;
  /** Browser TTL in seconds (via max-age); <= edge. */
  browser: number;
  /** Seconds a stale copy may still be served while one fetch refreshes it. */
  staleWhileRevalidate?: number;
}

const POLICIES: ReadonlyArray<{ match: (path: string) => boolean; policy: CachePolicy }> = [
  // Near-real-time: keep browsers nearly live, let the edge collapse crawler bursts.
  { match: (p) => p === '/api/v1/blocks/tip/height', policy: { edge: 10, browser: 5 } },
  { match: (p) => p === '/api/v1/fees/recommended', policy: { edge: 15, browser: 5 } },
  // Heavy aggregations (the crawler magnets); staleness invisible vs ~10 min blocks.
  // 120s edge matches mempool's observed max-age for pools/hashrate. Excludes the
  // disabled pool-detail stubs (/api/v1/mining/pool/:slug), which set their own
  // 1-day client backoff that must not be flattened to 120s.
  { match: (p) => p.startsWith('/api/v1/mining/') && !p.startsWith('/api/v1/mining/pool/'), policy: { edge: 120, browser: 60 } },
  { match: (p) => p.startsWith('/api/v1/statistics/'), policy: { edge: 120, browser: 60 } },
  { match: (p) => p === '/api/v1/difficulty-adjustment', policy: { edge: 120, browser: 60 } },
  // Ordpool statistics: answered from precomputed charts that move with every
  // block and every minute (ordpool-statistics-snapshots.ts); at most about a
  // minute behind at the edge, a stale copy served while one fetch refreshes.
  { match: (p) => p.startsWith('/api/v1/ordpool/statistics/'), policy: { edge: 60, browser: 30, staleWhileRevalidate: 60 } },
];

// NOTE: /api/v1/block/<hash> is intentionally NOT here. Unlike the raw-consensus
// esplora /api/block/<hash> (immutable, handled in electrs-proxy-middleware), the
// v1 endpoint returns mempool's BlockExtended, whose audit extras (matchRate,
// expectedFees, pool, CPFP) back-fill AFTER first serve. Its getBlock handler
// caches graduated by block age (recent 600s, old up to 30d); we let that stand
// rather than flatten it to a wrong 30d "immutable".

/** Resolve the cache policy for a request path, or undefined if not cacheable. */
export function findCachePolicy(path: string): CachePolicy | undefined {
  return POLICIES.find((entry) => entry.match(path))?.policy;
}

export function ordpoolCachePolicy(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }
  const policy = findCachePolicy(req.path);
  if (!policy) {
    return next();
  }

  // Wrap writeHead so our header is applied at flush time, after (and overriding)
  // whatever the upstream handler set. The cast is needed because writeHead has
  // several overload signatures we don't want to reproduce; we forward args verbatim.
  const originalWriteHead = res.writeHead.bind(res) as (...a: unknown[]) => Response;
  (res as unknown as { writeHead: (...a: unknown[]) => Response }).writeHead = (...args: unknown[]) => {
    const status = (typeof args[0] === 'number' ? args[0] : res.statusCode) || 0;
    // A 304 carries the same Cache-Control as the 200 it confirms.
    if ((status >= 200 && status < 300) || status === 304) {
      const swr = policy.staleWhileRevalidate ? `, stale-while-revalidate=${policy.staleWhileRevalidate}` : '';
      res.setHeader('Cache-Control', `public, max-age=${policy.browser}, s-maxage=${policy.edge}${swr}`);
      // Correct for compressed variants; never Vary on Cookie (that disables edge
      // caching). Append rather than replace, so we don't drop a Vary an upstream
      // handler already set (e.g. Origin/Accept from a future merge).
      const existingVary = res.getHeader('Vary');
      const vary = new Set(
        (typeof existingVary === 'string' ? existingVary.split(',') : [])
          .map((v) => v.trim()).filter(Boolean),
      );
      vary.add('Accept-Encoding');
      res.setHeader('Vary', [...vary].join(', '));
      // Drop upstream's bare `Expires` + `Pragma: public`, which would otherwise
      // fight the max-age we just set.
      res.removeHeader('Expires');
      res.removeHeader('Pragma');
    }
    return originalWriteHead(...args);
  };
  next();
}
