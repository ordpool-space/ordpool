import { NextFunction, Request, Response } from 'express';
import { OutgoingHttpHeaders } from 'http';
import { isRecursionPath } from './recursion-proxy-middleware';

// HACK --- Ordpool: CORS allowlist for api.ordpool.space.
//
// Browsers on our own sites (and local dev servers) may read this API
// cross-origin; any other page may not. A foreign origin gets no
// `Access-Control-Allow-Origin` at all (no 403): the request is still
// answered, the browser just refuses to hand the body to the page. A request
// without an `Origin` header (servers, curl) is not a CORS request and is
// answered as before.
//
// Two path classes keep `*`:
//
// 1. Inscription bytes and their helpers (`isPublicInscriptionPath`).
//    Inscriptions render in `sandbox="allow-scripts"` iframes on ordpool.space,
//    cat21.space and cubes, so their requests carry `Origin: null`. Allowing
//    `null` would allow everyone (any page can sandbox itself), so these paths
//    answer `*`, as ord does for the same public on-chain data.
//
// 2. Paths the Cloudflare edge caches (`isEdgeCachedPath`). Cloudflare does
//    not consider `Vary` values other than accept-encoding in caching
//    decisions by default, so a per-origin header on a cached response would
//    be served to every other origin: cat21.space would receive the copy
//    cached for ordpool.space and fail. These are public read-only GETs.
//
// The decision is applied at flush time inside a `res.writeHead` hook, so it
// wins over whatever a handler or a proxied upstream (electrs passes its own
// headers to writeHead) put on the response: an upstream
// `Access-Control-Allow-Origin: *` can never override the allowlist.

/** The production sites allowed to read this API from a browser. Exact strings. */
export const ORDPOOL_CORS_ORIGINS: readonly string[] = [
  'https://ordpool.space',
  'https://cat21.space',
  'https://cubes.haushoppe.art',
];

/** Local dev servers on any port. `www.*` hosts 301 to the bare host and need no entry. */
const LOCAL_DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/;

/** True when a browser on `origin` may read non-public responses of this API. */
export function isAllowedOrigin(origin: string): boolean {
  return ORDPOOL_CORS_ORIGINS.includes(origin) || LOCAL_DEV_ORIGIN.test(origin);
}

/**
 * Paths that serve inscription, stamp and atomical bytes, previews and the
 * preview helper assets (`ordpool.routes.ts` and the inscription-assets proxy
 * mounted in `index.ts`), plus the recursion endpoints
 * (`recursion-proxy-middleware.ts`).
 */
export function isPublicInscriptionPath(path: string): boolean {
  return (
    path.startsWith('/content/') ||
    path.startsWith('/preview/') ||
    path.startsWith('/stamp-content/') ||
    path.startsWith('/atomical-content/') ||
    path.startsWith('/resources/inscription-assets/') ||
    isRecursionPath(path)
  );
}

/**
 * Paths the Cloudflare Cache Rule on api.ordpool.space makes eligible for the
 * edge cache (`cloudflare/rules/api-ordpool-space-cache.json` in the
 * workspace). A path added to that rule must be added here in the same change.
 */
export function isEdgeCachedPath(path: string): boolean {
  return (
    path.startsWith('/api/v1/block/') ||
    path.startsWith('/api/block/') ||
    path.startsWith('/api/v1/mining/') ||
    path.startsWith('/api/v1/statistics/') ||
    path === '/api/v1/difficulty-adjustment' ||
    path === '/api/v1/blocks/tip/height' ||
    path === '/api/v1/fees/recommended' ||
    path.startsWith('/api/v1/ordpool/statistics/') ||
    path.startsWith('/api/tx/') ||
    path.startsWith('/content/') ||
    path.startsWith('/preview/') ||
    path.startsWith('/stamp-content/') ||
    path.startsWith('/atomical-content/')
  );
}

/**
 * The `Access-Control-Allow-Origin` value for a request, or `null` for none.
 * `perOrigin` says whether the answer depends on the `Origin` header, which is
 * when the response needs `Vary: Origin`.
 */
export function corsDecision(path: string, origin: string | undefined): { allowOrigin: string | null; perOrigin: boolean } {
  if (isPublicInscriptionPath(path) || isEdgeCachedPath(path)) {
    return { allowOrigin: '*', perOrigin: false };
  }
  if (origin !== undefined && isAllowedOrigin(origin)) {
    return { allowOrigin: origin, perOrigin: true };
  }
  return { allowOrigin: null, perOrigin: true };
}

type HeaderValue = string | number | string[] | undefined;

function varyTokens(value: HeaderValue): string[] {
  return (Array.isArray(value) ? value.join(',') : value === undefined ? '' : String(value))
    .split(',').map((v) => v.trim()).filter(Boolean);
}

/** Merge `Vary` values, keeping every token once (compared case-insensitively). */
export function varyWith(existing: HeaderValue, added: HeaderValue): string {
  const tokens = varyTokens(existing);
  for (const token of varyTokens(added)) {
    if (!tokens.some((t) => t.toLowerCase() === token.toLowerCase())) {
      tokens.push(token);
    }
  }
  return tokens.join(', ');
}

/**
 * Move the headers passed to `writeHead` onto the response with `setHeader`,
 * so the CORS decision in `ordpoolCors` sees (and overrides) them. A `Vary` is
 * merged, not replaced.
 */
function absorbWriteHeadHeaders(res: Response, headers: OutgoingHttpHeaders | (string | string[])[] | undefined): void {
  if (!headers) { return; }
  const entries: [string, HeaderValue][] = Array.isArray(headers)
    ? Array.from({ length: Math.floor(headers.length / 2) }, (_, i) => [String(headers[2 * i]), headers[2 * i + 1]])
    : Object.entries(headers);
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    if (value === undefined) { continue; }
    if (key === 'vary') {
      res.setHeader('Vary', varyWith(res.getHeader('Vary'), value));
      continue;
    }
    res.setHeader(name, value);
  }
}

export function ordpoolCors(req: Request, res: Response, next: NextFunction): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const { allowOrigin, perOrigin } = corsDecision(req.path, origin);

  const originalWriteHead = res.writeHead.bind(res) as (...a: unknown[]) => Response;
  (res as unknown as { writeHead: (...a: unknown[]) => Response }).writeHead = (...args: unknown[]) => {
    // writeHead(status, headers) or writeHead(status, statusMessage, headers).
    const headersAt = typeof args[1] === 'string' ? 2 : 1;
    absorbWriteHeadHeaders(res, args[headersAt] as OutgoingHttpHeaders | undefined);
    const rest = args.slice(0, headersAt);

    // Any Access-Control-* a handler or upstream set is replaced by the
    // decision below. Max-Age is the electrs proxy's preflight cache hint.
    for (const name of res.getHeaderNames()) {
      if (name.startsWith('access-control-') && name !== 'access-control-max-age') {
        res.removeHeader(name);
      }
    }
    if (allowOrigin !== null) {
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Accept,Authorization,Cache-Control,Content-Type,DNT,If-Modified-Since,Keep-Alive,Origin,User-Agent,X-Requested-With');
      res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count,X-Mempool-Auth,Retry-After');
    } else {
      res.removeHeader('Access-Control-Max-Age');
    }
    if (perOrigin) {
      res.setHeader('Vary', varyWith(res.getHeader('Vary'), 'Origin'));
    }
    return originalWriteHead(...rest);
  };
  next();
}
