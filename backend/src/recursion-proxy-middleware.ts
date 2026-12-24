import { NextFunction, Request, RequestHandler, Response } from 'express';
import * as http from 'http';
import { isIP } from 'net';
import { refusedAsServiceWorker, setContentPolicy } from './api/_ordpool/content-policy';
import { StreamingProxy } from './api/_ordpool/stream-from-upstream';

// HACK --- Ordpool: answer the recursion endpoints from our ord instance.
//
// A recursive inscription previewed at api.ordpool.space/preview/<id> calls
// its relative `/r/*` (and the older `/blockheight`, `/blocktime`,
// `/blockhash[/<height>]`) on api.ordpool.space. It runs in a
// `sandbox="allow-scripts"` iframe, so every such fetch is a CORS request
// from `Origin: null`. A redirect to another host fails that request unless
// the redirect itself carries `Access-Control-Allow-Origin`, so these paths are
// answered here, from the ord instance on the same machine, with
// `Access-Control-Allow-Origin: *`: the bytes are public on-chain data, as on
// ord, and allowing only `null` would allow everyone anyway (any page can
// sandbox itself).
//
// The visitor's IP goes along as `cf-connecting-ip`, so the ord instance's
// per-client limit counts each visitor of a recursive inscription on their own
// instead of all of them as one client (this backend). It is passed on only
// when this backend got it from the Cloudflare tunnel itself: the socket peer
// is loopback (the backend listens on 127.0.0.1, reached by cloudflared) and
// the value is a plain IP address.
//
// Status, Content-Type and Cache-Control come from the ord instance. The
// request goes out with `Accept-Encoding: identity`, so the body arrives
// uncompressed and no Content-Encoding has to be relayed; the Cloudflare edge
// compresses toward the browser. The Content-Security-Policy is our own
// (`content-policy.ts`): `/r/undelegated-content/<id>` serves inscribed bytes.

/** The ord instance on happysrv (INFRA.md, port 3838). */
export const DEFAULT_ORD_RECURSION_URL = 'http://127.0.0.1:3838';

/** True for the recursion endpoints (docs.ordinals.com/inscriptions/recursion.html). */
export function isRecursionPath(path: string): boolean {
  return (
    path.startsWith('/r/') ||
    path === '/blockheight' ||
    path === '/blocktime' ||
    path === '/blockhash' ||
    path.startsWith('/blockhash/')
  );
}

/** True for an IPv4 or IPv6 loopback address, IPv4-mapped forms included. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) { return false; }
  const v4 = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return address === '::1' || (isIP(v4) === 4 && v4.startsWith('127.'));
}

/**
 * The visitor IP to pass on to the ord instance, or null: the request's
 * `cf-connecting-ip` when the socket peer is loopback (the tunnel) and the
 * header holds exactly one IP address.
 */
export function visitorIpToForward(remoteAddress: string | undefined, header: string | string[] | undefined): string | null {
  if (!isLoopbackAddress(remoteAddress) || typeof header !== 'string') { return null; }
  const ip = header.trim();
  return isIP(ip) === 0 ? null : ip;
}

/** The response headers relayed from the ord instance. */
const RELAYED_HEADERS = ['content-type', 'cache-control'] as const;

export function createRecursionProxyMiddleware(ordBaseUrl: string = DEFAULT_ORD_RECURSION_URL, streaming = new StreamingProxy()): RequestHandler {
  const ord = new URL(ordBaseUrl);

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return next();
    }
    // Decide on the normalized path and forward exactly that path, so
    // `/r/../status` cannot pass the check here and reach a non-recursion
    // endpoint of the ord instance.
    let target: URL;
    try {
      target = new URL(req.url, ord);
    } catch {
      return next();
    }
    if (!isRecursionPath(target.pathname)) {
      return next();
    }

    if (refusedAsServiceWorker(req, res)) { return; }
    setContentPolicy(res);

    const headers: http.OutgoingHttpHeaders = {
      'accept': req.headers.accept || '*/*',
      'accept-encoding': 'identity',
    };
    const visitorIp = visitorIpToForward(req.socket.remoteAddress, req.headers['cf-connecting-ip']);
    if (visitorIp !== null) { headers['cf-connecting-ip'] = visitorIp; }

    streaming.stream('recursion', req, res, {
      label: 'recursion upstream',
      ownHeaders: { 'Access-Control-Allow-Origin': '*' },
      open: () => http.request({
        host: ord.hostname,
        port: Number(ord.port || 80),
        path: target.pathname + target.search,
        method: req.method,
        headers,
      }),
      responseHeaders: (ordRes) => {
        const relayed: http.OutgoingHttpHeaders = { 'access-control-allow-origin': '*' };
        for (const name of RELAYED_HEADERS) {
          const value = ordRes.headers[name];
          if (value !== undefined) { relayed[name] = value; }
        }
        return relayed;
      },
    });
  };
}
