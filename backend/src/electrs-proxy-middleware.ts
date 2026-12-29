import { NextFunction, Request, RequestHandler, Response } from 'express';
import * as http from 'http';
import { fullSummaryRequest, readSummaryInParts, SummaryPart } from './api/_ordpool/address-summary-parts';
import { isAddressRoute, isShCreatesCapRefusal, logShCreatesFallback } from './api/_ordpool/sh-creates-fallback';
import logger from './logger';
import { attachIsOtsCommit } from './api/ordpool-ots-flag';
import config from './config';
import { acceptedTxids, BroadcastEndpoint, broadcastLogDeps, recordBroadcast } from './api/_ordpool/ordpool-broadcast-log';
import { esploraTarget } from './api/_ordpool/esplora-fetch';
import { esploraReadiness, RbitcoinReadiness, sendNotReady } from './api/_ordpool/rbitcoin-readiness';
import {
  clientKey, EsploraProxyLimiter, EsploraProxyLimitsConfig, esploraProxyLimitsFromConfig, esploraRouteClass,
  MAX_HISTORY_LIMIT, MAX_OUTSPENDS_TXIDS, MAX_SUMMARY_LIMIT, sharedEsploraLimiter,
} from './api/_ordpool/esplora-proxy-limits';

// HACK --- Ordpool: cheap nginx replacement.
// Mempool's upstream production runs nginx in front of backend + electrs to path-route
// /api/v1/* → backend and /api/* → electrs (with the /api prefix stripped). We don't
// run nginx — the Cloudflare Tunnel forwards everything to this Node process. So we do
// the same path-rewriting in Express here, before any other route is matched.
//
// Mounted under '/api' in index.ts, so req.path arrives without that prefix
// (e.g. GET /api/v1/blocks → req.path === '/v1/blocks'). /v1/* falls through to
// upstream's normal routing; everything else streams to electrs.
//
// For our traffic (a few hundred req/s peak, mostly bots) the ~200µs Node proxy
// overhead vs. nginx's ~50µs is invisible relative to electrs's 10-100ms response time.
// If we ever scale to where the proxy itself becomes the bottleneck, this gets replaced
// by nginx in front of cloudflared and these lines deleted.
//
// HACK -- Ordpool: when `MEMPOOL.BACKEND === 'esplora'` (prod), upstream's
// `bitcoin.routes.ts:75-80` gates off `getTransaction`, so `/api/tx/<txid>`
// is served by this proxy. We intercept GET /tx/<64-hex> here, buffer the
// JSON body, and inject the tristate `isOtsCommit` field via
// `attachIsOtsCommit` so the frontend's OtsKnowledgeService can skip the
// lazy probe on the strip wire. Everything else streams through untouched.
// See ORDPOOL-FLAGS-ARCHITECTURE.md §4.
const TX_DETAIL_PATH = /^\/tx\/[0-9a-f]{64}$/i;

// HACK -- Ordpool: immutable-block edge cache for the esplora surface.
// A block addressed by hash never changes, so `/block/<hash>` and its
// sub-resources (txids/txs/header/raw) are cacheable ~forever — the electrs
// equivalent of the /api/v1/block/ tier and mempool's nginx `cache-forever`.
// electrs sends its own short Cache-Control, and this proxy passes electrs's
// headers straight to writeHead, so the cache-policy middleware (which runs
// BEFORE the proxy sets headers) can't win here — we overwrite the header on
// the electrs response directly. `req.path` is mount-stripped ('/api' removed),
// so a request to /api/block/<hash> arrives here as '/block/<hash>'.
// `/status` is EXCLUDED: a block's in_best_chain / next_best can flip on a reorg.
const IMMUTABLE_BLOCK_CACHE_CONTROL = 'public, max-age=86400, s-maxage=2592000';

/** True for esplora block resources whose bytes never change (safe to cache 30d). */
export function isImmutableEsploraBlockPath(reqPath: string): boolean {
  return reqPath.startsWith('/block/') && !reqPath.endsWith('/status');
}

/**
 * If `reqPath` is an immutable esplora block resource and the upstream returned
 * 2xx, overwrite the electrs Cache-Control (and drop its Expires/Pragma) so the
 * Cloudflare edge caches it long. Mutates `electrsRes.headers` in place.
 */
export function applyImmutableBlockCacheHeader(reqPath: string, electrsRes: http.IncomingMessage): void {
  const status = electrsRes.statusCode || 0;
  if (status < 200 || status >= 300) { return; }
  if (!isImmutableEsploraBlockPath(reqPath)) { return; }
  electrsRes.headers['cache-control'] = IMMUTABLE_BLOCK_CACHE_CONTROL;
  delete electrsRes.headers['expires'];
  delete electrsRes.headers['pragma'];
}

// HACK -- Ordpool: Cache-Control for the transaction routes. rbitcoin sends
// none, and once /api/tx/ is in the Cloudflare Cache Rule (respect origin) a
// path without one would get Cloudflare's default TTL. So every GET under
// /tx/<txid> gets an explicit header, overriding whatever the server sent:
// - /tx/<txid>, confirmed: an hour at the edge (a reorg deeper than that is
//   not expected to matter for a transaction page), a minute in the browser;
// - /tx/<txid>, unconfirmed or unknown: 5 s, it may confirm or be replaced;
// - /tx/<txid>/hex: 5 s. The witness of a txid can still change until its block
//   is settled, and the hex does not say whether it is;
// - /tx/<txid>/status and /outspend/<n>: change on confirmation and on a
//   spend, 5 s;
// - any non-2xx (a transaction not seen yet may exist a moment later): no-store.
const TX_ROUTE = /^\/tx\/[0-9a-f]{64}(\/hex|\/status|\/outspend\/\d+)?$/i;
export const TX_CACHE_CONTROL = {
  confirmed: 'public, max-age=60, s-maxage=3600',
  unconfirmed: 'public, max-age=5, s-maxage=5',
  mutable: 'public, max-age=5, s-maxage=5',
  error: 'no-store',
} as const;

/**
 * Set the Cache-Control of a GET transaction route on `headers` (the Esplora
 * server's response headers, mutated in place). `confirmed` is the parsed
 * `status.confirmed` of a /tx/<txid> body, undefined when not read.
 * Other paths are left alone.
 */
export function applyTxCacheHeader(reqPath: string, statusCode: number | undefined, headers: http.IncomingHttpHeaders | http.OutgoingHttpHeaders, confirmed?: boolean): void {
  const m = TX_ROUTE.exec(reqPath);
  if (!m) { return; }
  const status = statusCode || 0;
  let value: string;
  if (status < 200 || status >= 300) {
    value = TX_CACHE_CONTROL.error;
  } else if (m[1]) {
    value = TX_CACHE_CONTROL.mutable;
  } else {
    value = confirmed === true ? TX_CACHE_CONTROL.confirmed : TX_CACHE_CONTROL.unconfirmed;
  }
  headers['cache-control'] = value;
  delete headers['expires'];
  delete headers['pragma'];
}

const TIP_HEIGHT_PATH = '/blocks/tip/height';

/** The tip moves with every block: 5 s, and an answer without a height is not kept. Mutates `electrsRes.headers` in place. */
function applyTipHeightCacheHeader(reqPath: string, electrsRes: http.IncomingMessage): void {
  if (reqPath !== TIP_HEIGHT_PATH) { return; }
  electrsRes.headers['cache-control'] = electrsRes.statusCode === 200 ? TX_CACHE_CONTROL.mutable : TX_CACHE_CONTROL.error;
  delete electrsRes.headers['expires'];
  delete electrsRes.headers['pragma'];
}

// HACK -- Ordpool: the access rules upstream's nginx applies in front of this
// split, which a plain path-router loses.
//
// `/api/internal/` (electrs) and `/api/v1/internal/` (backend) answer 403 to
// external clients, as in upstream's `production/nginx/location-api.conf`.
// Upstream can tell internal from external by source address; we cannot,
// because cloudflared reaches this process over loopback, so every request
// here is external and the block is unconditional. Our own backend talks to
// electrs directly (ESPLORA.UNIX_SOCKET_PATH or ESPLORA.REST_API_URL) and
// never goes through this proxy.
// Case-insensitive because Express route matching is.
const INTERNAL_PATH = /^\/(v1\/)?internal(\/|$)/i;

// Request bodies are capped at upstream nginx's `client_max_body_size 10m`
// (`production/nginx/http-basic.conf`). electrs buffers a whole body before
// routing it.
export const MAX_PROXIED_BODY_BYTES = 10 * 1024 * 1024;

// HACK -- Ordpool: only the Esplora routes our own apps call are public
// (ordpool.space, cat21.space, cubes, ordpool-sdk). This is not a public
// Esplora API: every other route answers 404 here and never reaches electrs
// or rbitcoin. Adding a route means a consumer of ours calls it; name the call
// site in the commit.
const HEX64 = '[0-9a-fA-F]{64}';
const PUBLIC_ESPLORA_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', new RegExp(`^/tx/${HEX64}(/hex|/status|/outspend/\\d+)?$`)],
  ['GET', /^\/txs\/outspends$/],
  ['POST', /^\/tx$/],
  ['POST', /^\/txs\/(test|package)$/],
  ['GET', new RegExp(`^/address/[^/]+(/txs|/txs/summary(/${HEX64})?|/txs/chain(/${HEX64})?|/txs/mempool|/utxo)?$`)],
  ['GET', new RegExp(`^/scripthash/${HEX64}(/txs|/txs/summary(/${HEX64})?|/txs/chain(/${HEX64})?|/txs/mempool|/utxo)?$`)],
  ['GET', /^\/address-prefix\/[^/]+$/],
  // `/txids`: ordpool-parser's testdata tool captures a block's txid list.
  ['GET', new RegExp(`^/block/${HEX64}(/header|/txids|/txs/\\d+|/txid/\\d+)?$`)],
  ['GET', /^\/block-height\/\d+$/],
  ['GET', /^\/blocks\/tip\/height$/],
];

/** Whether `reqPath` (mount-stripped, no query) is a public Esplora route for `method`. */
export function isPublicEsploraRoute(method: string, reqPath: string): boolean {
  return PUBLIC_ESPLORA_ROUTES.some(([m, re]) => m === method && re.test(reqPath));
}

// The query parameters our apps send: `after_txid` (history paging), `txids`
// (/txs/outspends), `maxfeerate` (/txs/test), `limit`, `order` and `offset`
// (rbitcoin's paged address history). Everything else is dropped, so a visitor
// cannot set the server's own knobs (`max_txs`, rbitcoin's `asof`).
const PUBLIC_QUERY_KEYS = new Set(['after_txid', 'txids', 'maxfeerate', 'limit', 'order', 'offset']);

// Keys whose value has a fixed shape. A key that occurs more than once or
// whose value is outside its shape is dropped, so the server only ever sees
// one well-formed value. rbitcoin checks the ranges itself (400 outside):
// `limit` 1 to 1000, 1 to 5000 on /txs/summary, four digits cover the largest
// maximum; `offset` 0 to a maximum derived from its scripthash cap, nine
// digits cover it.
const QUERY_VALUE_SHAPES: ReadonlyMap<string, RegExp> = new Map([
  ['limit', /^[0-9]{1,4}$/],
  ['order', /^(asc|desc)$/],
  ['offset', /^[0-9]{1,9}$/],
]);

/** The 501 body for a paged history request while electrs is the upstream. */
export const PAGING_NEEDS_RBITCOIN = 'paging needs the rbitcoin upstream';

/** The 503 body when reorgs moved the history under a summary read in parts. */
export const SUMMARY_MOVED = 'the chain moved while the history was read, retry shortly';

/** The history summary of an address or a script, with or without its cursor segment (`path` without its query). */
const SUMMARY_PATH = /\/txs\/summary(\/|$)/;

/**
 * Whether the public form of `url` carries a parameter electrs would ignore
 * and answer with other rows: `limit`, `order`, `offset`, and on /txs/summary
 * an `after_txid` in the query. `electrsQuery` has moved a usable cursor into
 * the path, so what is left there is empty, given twice or no txid.
 */
export function hasRbitcoinOnlyQuery(url: string): boolean {
  const q = url.indexOf('?');
  if (q === -1) { return false; }
  const params = new URLSearchParams(publicQuery(url).slice(q + 1));
  return [...QUERY_VALUE_SHAPES.keys()].some((k) => params.has(k)) || (params.has('after_txid') && SUMMARY_PATH.test(url.slice(0, q)));
}

function isKeptQueryKey(params: URLSearchParams, key: string): boolean {
  if (!PUBLIC_QUERY_KEYS.has(key)) { return false; }
  const shape = QUERY_VALUE_SHAPES.get(key);
  if (!shape) { return true; }
  const values = params.getAll(key);
  return values.length === 1 && shape.test(values[0]);
}

/**
 * Keep only the query parameters in PUBLIC_QUERY_KEYS, each value-shaped one
 * once and well-formed. URLSearchParams decodes keys and values, which matters
 * because the server decodes them too (`max%5Ftxs` is `max_txs` to it). A URL
 * whose parameters are all kept stays byte-identical.
 */
export function publicQuery(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) { return url; }
  const params = new URLSearchParams(url.slice(q + 1));
  const dropped = [...new Set(params.keys())].filter((k) => !isKeptQueryKey(params, k));
  // On /txs/chain the cursor is a path segment; `after_txid` there is dropped
  // like an unknown key (electrs ignores it, rbitcoin answers 400), so the
  // public API is the same whichever Esplora server is behind it.
  if (params.has('after_txid') && /\/txs\/chain(\/|$)/.test(url.slice(0, q)) && !dropped.includes('after_txid')) {
    dropped.push('after_txid');
  }
  for (const k of dropped) { params.delete(k); }
  // A well-formed `limit` above the route's maximum is lowered to it.
  const maxLimit = SUMMARY_PATH.test(url.slice(0, q)) ? MAX_SUMMARY_LIMIT : MAX_HISTORY_LIMIT;
  const clamped = params.has('limit') && Number(params.get('limit')) > maxLimit;
  if (clamped) { params.set('limit', String(maxLimit)); }
  if (!dropped.length && !clamped) { return url; }
  const rest = params.toString();
  return rest ? `${url.slice(0, q)}?${rest}` : url.slice(0, q);
}

/**
 * The request sent to electrs. electrs answers /txs/summary with up to
 * --rest-default-max-address-summary-txs rows (5000, ordpool-electrs
 * src/config.rs) and ignores `limit`, so a summary `limit` of
 * MAX_SUMMARY_LIMIT (after publicQuery's clamp) asks for what electrs answers
 * without it and is dropped. The summary's cursor is a path segment for
 * electrs (src/rest.rs, `last_seen_txid`): it ignores `after_txid` there and
 * would answer the first page again, so the cursor moves into the path, if it
 * is exactly one txid of 64 hex digits. Any other cursor and every other
 * rbitcoin-only parameter stays, and electrs is not asked
 * (`hasRbitcoinOnlyQuery`).
 */
export function electrsQuery(url: string): string {
  const pub = publicQuery(url);
  const q = pub.indexOf('?');
  if (q === -1 || !SUMMARY_PATH.test(pub.slice(0, q))) { return pub; }
  let path = pub.slice(0, q);
  const params = new URLSearchParams(pub.slice(q + 1));
  const isFullLength = params.get('limit') === String(MAX_SUMMARY_LIMIT);
  const cursors = params.getAll('after_txid');
  const isCursorMoved = path.endsWith('/summary') && cursors.length === 1 && new RegExp(`^${HEX64}$`).test(cursors[0]);
  if (!isFullLength && !isCursorMoved) { return pub; }
  if (isFullLength) { params.delete('limit'); }
  if (isCursorMoved) {
    path += `/${cursors[0]}`;
    params.delete('after_txid');
  }
  const rest = params.toString();
  return rest ? `${path}?${rest}` : path;
}

// HACK -- Ordpool: the broadcast log (api/_ordpool/ordpool-broadcast-log.ts).
// `POST /tx` and `POST /txs/package` are the two routes that put a
// transaction on the network; `/txs/test` is a dry run and is not logged.
// electrs answers both with a short body (a txid, or bitcoind's
// submitpackage result for at most 25 transactions); a longer one is not an
// acceptance this log understands and is not read past this cap.
const MAX_BROADCAST_ANSWER_BYTES = 1024 * 1024;

/** The broadcast route a request is, or null. `reqPath` is mount-stripped. */
export function broadcastEndpointOf(method: string, reqPath: string): BroadcastEndpoint | null {
  if (method !== 'POST') { return null; }
  if (reqPath === '/tx') { return 'tx'; }
  if (reqPath === '/txs/package') { return 'package'; }
  return null;
}

// HACK -- Ordpool: a transaction is sent on only if it is hex. `POST /tx` is one
// transaction as text; `POST /txs/test` and `POST /txs/package` are a JSON array
// of them. The check follows the most lenient Esplora server (rbitcoin, which
// trims whitespace and double quotes around a `/tx` body before it decodes), so
// it refuses nothing a server would take. Of a `/tx` body only the hex is sent
// on, without what surrounds it; a list is sent on as it came.
type TxBodyKind = 'one' | 'list';

const NOT_HEX = /[^0-9a-fA-F]/;

function txBodyKind(method: string, reqPath: string): TxBodyKind | null {
  if (method !== 'POST') { return null; }
  if (reqPath === '/tx') { return 'one'; }
  return reqPath === '/txs/test' || reqPath === '/txs/package' ? 'list' : null;
}

function isTxHex(s: string): boolean {
  return s.length > 0 && s.length % 2 === 0 && !NOT_HEX.test(s);
}

/** The hex of the one transaction a `POST /tx` body carries, without surrounding whitespace and double quotes, or null. */
export function txHexOf(body: string): string | null {
  const text = body.trim();
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === '"') { start++; }
  while (end > start && text[end - 1] === '"') { end--; }
  const hex = text.slice(start, end);
  return isTxHex(hex) ? hex : null;
}

/** Whether a `POST /txs/test` or `POST /txs/package` body is a JSON array of transactions in hex. The count is the server's to judge. */
export function isTxHexListBody(body: string): boolean {
  let list: unknown;
  try {
    list = JSON.parse(body);
  } catch {
    return false;
  }
  return Array.isArray(list) && list.every((tx) => typeof tx === 'string' && isTxHex(tx));
}

/**
 * Called once electrs has answered a broadcast and the answer went to the
 * client. Never awaited by the proxy.
 */
export type BroadcastObserver = (endpoint: BroadcastEndpoint, origin: string | undefined, status: number, body: string) => void;

/** Records what electrs accepted, when the backend has a database. */
export function broadcastLogObserver(electrsBaseUrl: string): BroadcastObserver {
  const deps = broadcastLogDeps(electrsBaseUrl);
  return (endpoint, origin, status, body) => {
    if (!config.DATABASE.ENABLED) { return; }
    const txids = acceptedTxids(endpoint, status, body);
    if (txids.length) {
      void recordBroadcast(deps, endpoint, origin, txids);
    }
  };
}

// rbitcoin's Esplora trusts `x-rbitcoin-client` on its unix listener and
// keys a per-client join cache on it (`JoinClient`,
// `crates/rbitcoin-esplora/src/server.rs`). A visitor who sets it could fill
// that cache with random ids, so the proxy never forwards it.
//
// The others are hop-by-hop headers: they describe the connection between the
// visitor and this process and end here. `transfer-encoding` and
// `content-length` describe the forwarded body and stay.
const DROPPED_CLIENT_HEADERS = ['x-rbitcoin-client', 'trailer', 'te', 'expect', 'keep-alive', 'proxy-connection', 'upgrade'];

/** The visitor's request headers as sent on to Esplora. */
export function upstreamHeaders(reqHeaders: http.IncomingHttpHeaders, host: string, identityEncoding: boolean): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = { ...reqHeaders, host };
  for (const name of DROPPED_CLIENT_HEADERS) { delete headers[name]; }
  if (identityEncoding) { headers['accept-encoding'] = 'identity'; }
  return headers;
}

/**
 * `socketPath`: when set, the proxy reaches the Esplora server over this unix
 * socket instead of `electrsBaseUrl`. It defaults to `ESPLORA.UNIX_SOCKET_PATH`,
 * the setting the rest of the backend follows, because a server such as
 * rbitcoin listens on either a socket or a TCP port, not both.
 *
 * `shCreatesFallbackUrl`: where an address query goes that the socket server
 * refuses with rbitcoin's `--max-sh-creates` 503. It defaults to
 * `ESPLORA.SH_CREATES_FALLBACK_URL`; empty means no fallback, and the 503
 * reaches the client.
 *
 * `readiness`: the socket server's readiness gate (`rbitcoin-readiness.ts`).
 * While it is closed every public route answers 503 "upstream not ready"
 * without asking the upstream. Without a socket there is no gate.
 */
export function createElectrsProxyMiddleware(
  electrsBaseUrl: string | undefined,
  onBroadcast: BroadcastObserver = broadcastLogObserver(electrsBaseUrl || 'http://127.0.0.1:3000'),
  socketPath: string | null = esploraTarget().socketPath,
  limits: EsploraProxyLimitsConfig = esploraProxyLimitsFromConfig(),
  limiter: EsploraProxyLimiter = sharedEsploraLimiter(),
  shCreatesFallbackUrl: string = config.ESPLORA?.SH_CREATES_FALLBACK_URL || '',
  readiness: RbitcoinReadiness | null = socketPath ? esploraReadiness() : null,
): RequestHandler {
  const gate = socketPath ? readiness : null;
  const upstreamTimeoutMs = limits.upstreamTimeoutMs;
  const fallbackHost = shCreatesFallbackUrl ? new URL(shCreatesFallbackUrl) : null;
  const fallbackUpstream: http.RequestOptions | null = fallbackHost
    ? { host: fallbackHost.hostname, port: Number(fallbackHost.port || '80') }
    : null;
  const electrsHost = new URL(electrsBaseUrl || 'http://127.0.0.1:3000');
  const port = electrsHost.port || '80';
  const hostHeader = socketPath ? 'localhost' : `${electrsHost.hostname}:${port}`;
  const tcpUpstream: http.RequestOptions = { host: electrsHost.hostname, port: Number(port) };
  const upstream: http.RequestOptions = socketPath ? { socketPath } : tcpUpstream;

  return (req: Request, res: Response, next: NextFunction) => {
    // HACK -- Ordpool: answer the browser CORS preflight here, so an OPTIONS
    // never reaches electrs. electrs has no OPTIONS route and 404s it; a 404
    // fails the preflight, so the browser suppresses the real request. That
    // kills every cross-origin non-simple request to this API, e.g. the
    // inscribe package broadcast's `application/json` POST to /txs/package and
    // /txs/test (a `text/plain` tx POST is CORS-simple and needs no preflight,
    // which is why mint was unaffected). The global CORS middleware ahead of
    // this proxy sets the `Access-Control-*` headers; a 204 here carries them.
    // `Max-Age` lets the browser cache the preflight so a multi-POST broadcast
    // does not re-preflight each leg. Upstream's nginx answers OPTIONS the same
    // way in front of this split, so it is the nginx-replacement's job.
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Max-Age', '86400');
      res.status(204).end();
      return;
    }
    if (INTERNAL_PATH.test(req.path)) {
      res.status(403).end();
      return;
    }
    if (req.path === '/v1' || req.path.startsWith('/v1/')) {
      return next();
    }
    if (!isPublicEsploraRoute(req.method, req.path)) {
      // no-store: /api/block/ is in the Cloudflare Cache Rule (respect
      // origin), and a 404 without Cache-Control is cached there with
      // Cloudflare's default TTL, so a route opened here would keep
      // answering 404 from the edge after the deploy.
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
      return;
    }
    // HACK -- Ordpool: `limit`, `order` and `offset` are rbitcoin's. Without a
    // socket the upstream is electrs, which ignores them and would answer
    // another page in another order with 200, so such a request is refused here.
    // The summary at its full length is the exception (electrsQuery).
    const upstreamPath = socketPath === null ? electrsQuery(req.url) : publicQuery(req.url);
    if (socketPath === null && hasRbitcoinOnlyQuery(upstreamPath)) {
      res.status(501).type('text/plain').send(PAGING_NEEDS_RBITCOIN);
      return;
    }
    // HACK -- Ordpool: rbitcoin answers incompletely before its /readyz is ok,
    // so nothing is asked of it until then (rbitcoin-readiness.ts).
    if (gate && !gate.isReady()) {
      limiter.noteGated();
      sendNotReady(res);
      return;
    }
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_PROXIED_BODY_BYTES) {
      res.status(413).end();
      return;
    }
    // HACK -- Ordpool: backpressure (api/_ordpool/esplora-proxy-limits.ts).
    if (req.path === '/txs/outspends') {
      const txids = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1)).get('txids') ?? '';
      if (txids.split(',').length > MAX_OUTSPENDS_TXIDS) {
        res.status(400).type('text/plain').send(`at most ${MAX_OUTSPENDS_TXIDS} txids`);
        return;
      }
    }
    // A slot for the request's class, waited for if the class or this
    // client's share of it is full; 503 when the wait runs out.
    const ticket = limiter.acquire(esploraRouteClass(req.method, req.path), clientKey(req.headers['cf-connecting-ip'], req.socket.remoteAddress));
    let release: (() => void) | null = null;
    // Upstream requests of this client request: aborted when the client goes
    // away or the deadline passes; the slot is freed when the response closes.
    const upstreamReqs: http.ClientRequest[] = [];
    let timedOut = false;
    res.on('close', () => {
      if (release) { release(); } else { ticket.cancel(); }
      if (!res.writableFinished) {
        for (const r of upstreamReqs) { r.destroy(); }
      }
    });
    const answerTimeout = (): void => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // 503 with Retry-After, not 504: Cloudflare replaces an origin 504
      // (and 502) with its own page without our CORS headers, and the
      // browser then sees a CORS failure; an origin 503 reaches it whole.
      res.setHeader('Retry-After', String(limits.retryAfterS));
      res.status(503).type('text/plain').send('upstream timeout');
    };
    // The deadline is an idle timeout: it runs from the upstream request and
    // starts again with every sign of life on that exchange (the upstream's
    // headers, each body chunk either way), so a slow but streaming answer is
    // never cut. It runs on the global timers, which tests drive with fake time.
    const rearmUpstreamDeadline = new Map<http.ClientRequest, () => void>();
    const watch = (r: http.ClientRequest): http.ClientRequest => {
      upstreamReqs.push(r);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const disarm = (): void => {
        if (timer) { clearTimeout(timer); }
        timer = null;
      };
      const arm = (): void => {
        disarm();
        timer = setTimeout(() => {
          timer = null;
          timedOut = true;
          r.destroy(new Error(`upstream timeout after ${upstreamTimeoutMs} ms`));
          answerTimeout();
        }, upstreamTimeoutMs);
      };
      arm();
      rearmUpstreamDeadline.set(r, arm);
      r.on('response', (upstreamRes: http.IncomingMessage) => {
        arm();
        upstreamRes.on('data', arm);
        upstreamRes.on('end', disarm);
        upstreamRes.on('close', disarm);
      });
      r.on('close', () => {
        disarm();
        rearmUpstreamDeadline.delete(r);
      });
      return r;
    };
    ticket.granted.then((granted) => {
      if (!granted) {
        if (!res.headersSent && !res.destroyed) {
          res.setHeader('Retry-After', String(limits.retryAfterS));
          res.status(503).type('text/plain').send('busy, retry shortly');
        }
        return;
      }
      if (res.destroyed || res.writableEnded) { granted(); return; }
      release = granted;
      const kind = txBodyKind(req.method, req.path);
      if (kind) { checkThenForward(kind); return; }
      // HACK -- Ordpool: rbitcoin reads the full history summary in parts (api/_ordpool/address-summary-parts.ts).
      const summary = socketPath !== null && req.method === 'GET' ? fullSummaryRequest(upstreamPath) : null;
      if (summary) { req.resume(); void answerSummary(summary); return; }
      guarded(() => forward());
    });

    // Node throws synchronously for a message it cannot build. That ends this
    // one exchange with a 502 and nothing else.
    let unsendable = false;
    const guarded = (step: () => void): void => {
      try {
        step();
      } catch (e) {
        unsendable = true;
        logger.warn(`electrs proxy cannot forward ${req.method} ${req.url}: ${e instanceof Error ? e.message : e}`);
        for (const r of upstreamReqs) { r.destroy(); }
        req.resume();
        if (!res.headersSent) {
          res.status(502).send('electrs proxy error');
        } else {
          res.destroy();
        }
      }
    };

    // HACK -- Ordpool: reads a transaction body whole and checks it before the
    // upstream request begins. The slot is held meanwhile, so a client that
    // stops sending is cut off by the same idle deadline as an upstream.
    const checkThenForward = (kind: TxBodyKind): void => {
      const chunks: Buffer[] = [];
      let received = 0;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        done = true;
        clearTimeout(timer);
        chunks.length = 0;
      };
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish();
          answerTimeout();
          req.resume();
        }, upstreamTimeoutMs);
      };
      arm();
      res.on('close', finish);
      req.on('data', (chunk: Buffer) => {
        if (done) { return; }
        received += chunk.length;
        if (received > MAX_PROXIED_BODY_BYTES) {
          finish();
          res.status(413).end();
          return;
        }
        chunks.push(chunk);
        arm();
      });
      req.on('end', () => {
        if (done) { return; }
        const body = Buffer.concat(chunks);
        finish();
        const text = body.toString('utf8');
        if (kind === 'one') {
          const hex = txHexOf(text);
          if (hex === null) {
            res.status(400).type('text/plain').send('expected a transaction in hex');
            return;
          }
          guarded(() => forward(Buffer.from(hex)));
          return;
        }
        if (!isTxHexListBody(text)) {
          res.status(400).type('text/plain').send('expected a JSON array of transactions in hex');
          return;
        }
        guarded(() => forward(body));
      });
    };

    /** Answers the request from electrs, after rbitcoin refused it (`shCreatesFallbackUrl`). */
    const askElectrs = (): void => {
      logShCreatesFallback('proxy', req.url);
      if (res.writableEnded || res.destroyed) { return; }
      guarded(() => watch(http.request({
        ...fallbackUpstream,
        path: electrsQuery(req.url),
        method: 'GET',
        headers: upstreamHeaders(req.headers, `${fallbackHost?.hostname}:${fallbackHost?.port || '80'}`, false),
      }, (fallbackRes) => {
        res.writeHead(fallbackRes.statusCode || 502, fallbackRes.headers);
        fallbackRes.pipe(res);
      })).on('error', (err) => {
        if (timedOut || unsendable || res.destroyed) { return; }
        logger.warn(`electrs fallback error for ${req.method} ${req.url}: ${err.message}`);
        if (!res.headersSent) {
          res.status(502).send('electrs proxy error');
        }
      }).end());
    };

    /** The upstream request failed: closes the readiness gate when no server is on the socket, answers 502 otherwise. */
    const answerUpstreamError = (err: Error): void => {
      // A timeout has answered 503 already; a client that went away gets nothing.
      if (timedOut || unsendable || res.destroyed) { return; }
      // HACK -- Ordpool: no server on rbitcoin's socket (a restart) closes the
      // readiness gate at once, and the answer is the closed gate's.
      if (gate?.closeOnSocketGone(err)) {
        if (!res.headersSent) {
          limiter.noteGated();
          sendNotReady(res);
        }
        return;
      }
      logger.warn(`electrs proxy error for ${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) {
        res.status(502).send('electrs proxy error');
      }
    };

    /** One request to the Esplora server whose answer is read whole. */
    const readPart = (url: string): Promise<SummaryPart> => new Promise((resolve, reject) => {
      const headers = upstreamHeaders(req.headers, hostHeader, true);
      // A part is always read whole: the visitor's validators belong to the assembled answer.
      for (const name of ['if-none-match', 'if-modified-since', 'range', 'if-range', 'transfer-encoding', 'content-length']) { delete headers[name]; }
      const partReq = watch(http.request({ ...upstream, path: url, method: 'GET', headers }, (partRes) => {
        const chunks: Buffer[] = [];
        partRes.on('data', (c: Buffer) => chunks.push(c));
        partRes.on('end', () => resolve({ status: partRes.statusCode || 502, headers: partRes.headers, body: Buffer.concat(chunks) }));
        partRes.on('error', reject);
      }));
      partReq.on('error', reject);
      partReq.end();
    });

    // HACK -- Ordpool: the history summary at its full length. Nothing is sent
    // before the last part is there: a refusal in any part hands the whole
    // request to electrs, so an answer never holds rows of two servers.
    const answerSummary = async ({ path, cursor }: { path: string; cursor: string | null }): Promise<void> => {
      try {
        const result = await readSummaryInParts(path, cursor, readPart);
        if (res.destroyed || res.headersSent) { return; }
        if (result.kind === 'moved') {
          res.setHeader('Retry-After', String(limits.retryAfterS));
          res.status(503).type('text/plain').send(SUMMARY_MOVED);
          return;
        }
        if (result.kind === 'answer') {
          const { status, headers, body } = result.part;
          if (fallbackUpstream !== null && isShCreatesCapRefusal(status, body.toString('utf8'))) {
            askElectrs();
            return;
          }
          res.writeHead(status, headers);
          res.end(body);
          return;
        }
        const headers: http.OutgoingHttpHeaders = { ...result.headers, 'content-length': String(result.body.length) };
        // They describe the first part, not the assembled answer.
        for (const name of ['transfer-encoding', 'etag', 'last-modified']) { delete headers[name]; }
        res.writeHead(200, headers);
        res.end(result.body);
      } catch (e) {
        answerUpstreamError(e instanceof Error ? e : new Error(String(e)));
      }
    };

    /** `body`: what is sent on when the request body has been read already; otherwise it is streamed. */
    const forward = (body?: Buffer): void => {
      const injectOtsCommit = req.method === 'GET' && TX_DETAIL_PATH.test(req.path);
      const broadcastEndpoint = broadcastEndpointOf(req.method, req.path);
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      // HACK -- Ordpool: an address query that the socket server refuses with
      // rbitcoin's `--max-sh-creates` 503 is answered by electrs over TCP
      // (`shCreatesFallbackUrl`), see `sh-creates-fallback.ts`. Only with a
      // socket and a fallback configured; electrs on TCP alone has no such
      // refusal, and without a fallback the 503 reaches the client. A request with
      // `limit`, `order` or `offset`, or a summary cursor that is no txid, is not
      // sent there: electrs ignores them and would answer a different page in a
      // different order with 200, so the refusal reaches the client instead. The
      // summary at its full length is the exception (electrsQuery): electrs
      // answers it without the `limit`.
      const shFallback = socketPath !== null && fallbackUpstream !== null && req.method === 'GET' && isAddressRoute(req.path) && !hasRbitcoinOnlyQuery(electrsQuery(req.url));
      const headers = upstreamHeaders(req.headers, hostHeader, broadcastEndpoint !== null || shFallback || injectOtsCommit);
      if (body) {
        // The client's framing describes the body it sent, not this one.
        delete headers['transfer-encoding'];
        headers['content-length'] = String(body.length);
      }
      const proxyReq = watch(http.request({
        ...upstream,
        path: upstreamPath,
        method: req.method,
        // A broadcast answer is read by the broadcast log, a refusal is read
        // for its reason, and a tx detail is read for isOtsCommit and its
        // confirmation (Cache-Control), so all three are asked for uncompressed.
        headers,
      }, (electrsRes) => {
        applyImmutableBlockCacheHeader(req.path, electrsRes);
        if (req.method === 'GET') { applyTxCacheHeader(req.path, electrsRes.statusCode, electrsRes.headers); }
        applyTipHeightCacheHeader(req.path, electrsRes);
        if (shFallback && electrsRes.statusCode === 503) {
          const chunks: Buffer[] = [];
          electrsRes.on('data', (c: Buffer) => chunks.push(c));
          electrsRes.on('end', () => {
            const body = Buffer.concat(chunks);
            if (!isShCreatesCapRefusal(503, body.toString('utf8'))) {
              res.writeHead(503, electrsRes.headers);
              res.end(body);
              return;
            }
            askElectrs();
          });
          return;
        }
        if (!injectOtsCommit) {
          res.writeHead(electrsRes.statusCode || 502, electrsRes.headers);
          if (broadcastEndpoint) {
            // Read the answer alongside the pipe, and hand it over only once
            // the client has it all.
            const status = electrsRes.statusCode || 502;
            const chunks: Buffer[] = [];
            let size = 0;
            electrsRes.on('data', (c: Buffer) => {
              size += c.length;
              if (size <= MAX_BROADCAST_ANSWER_BYTES) { chunks.push(c); }
            });
            res.on('finish', () => {
              if (size > MAX_BROADCAST_ANSWER_BYTES) { return; }
              try {
                onBroadcast(broadcastEndpoint, origin, status, Buffer.concat(chunks).toString('utf8'));
              } catch (e) {
                logger.err(`broadcast log observer failed for ${req.method} ${req.path}: ${e instanceof Error ? e.message : e}`);
              }
            });
          }
          electrsRes.pipe(res);
          return;
        }
        // Buffer the small (~1-3 KB) tx-detail JSON so we can inject
        // `isOtsCommit`. If anything looks off (non-200, content-encoding,
        // unparseable body, missing txid), fall back to a clean passthrough
        // so we never corrupt a response we don't understand.
        const status = electrsRes.statusCode || 502;
        const encoding = electrsRes.headers['content-encoding'];
        if (status !== 200 || encoding) {
          res.writeHead(status, electrsRes.headers);
          electrsRes.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        electrsRes.on('data', (c: Buffer) => chunks.push(c));
        electrsRes.on('end', () => {
          const body = Buffer.concat(chunks);
          try {
            const tx = JSON.parse(body.toString('utf8'));
            if (!tx || typeof tx.txid !== 'string') {
              res.writeHead(status, electrsRes.headers);
              res.end(body);
              return;
            }
            attachIsOtsCommit(tx);
            const out = Buffer.from(JSON.stringify(tx));
            const headers: http.OutgoingHttpHeaders = { ...electrsRes.headers };
            applyTxCacheHeader(req.path, status, headers, tx.status?.confirmed === true);
            headers['content-length'] = String(out.length);
            delete headers['transfer-encoding'];
            res.writeHead(status, headers);
            res.end(out);
          } catch {
            res.writeHead(status, electrsRes.headers);
            res.end(body);
          }
        });
        electrsRes.on('error', () => {
          if (!res.headersSent) {
            res.status(502).send('electrs proxy stream error');
          }
        });
      }));
      let bodyTooLarge = false;
      proxyReq.on('error', (err) => {
        if (!bodyTooLarge) { answerUpstreamError(err); }
      });
      if (body) {
        proxyReq.write(body);
        proxyReq.end();
        return;
      }
      // Counted while streaming, because a chunked body declares no length.
      let received = 0;
      req.on('data', (chunk: Buffer) => {
        if (bodyTooLarge || unsendable) { return; }
        received += chunk.length;
        if (received > MAX_PROXIED_BODY_BYTES) {
          bodyTooLarge = true;
          proxyReq.destroy();
          if (!res.headersSent) {
            res.status(413).end();
          }
          req.resume();
          return;
        }
        rearmUpstreamDeadline.get(proxyReq)?.();
        guarded(() => {
          if (!proxyReq.write(chunk)) {
            req.pause();
            proxyReq.once('drain', () => req.resume());
          }
        });
      });
      req.on('end', () => {
        if (!bodyTooLarge && !unsendable) { guarded(() => proxyReq.end()); }
      });
    };
  };
}
