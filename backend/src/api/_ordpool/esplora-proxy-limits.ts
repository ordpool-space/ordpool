import { AsyncLocalStorage } from 'async_hooks';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { isIPv6 } from 'net';
import config from '../../config';
import logger from '../../logger';
import { esploraIsReady, sendNotReady } from './rbitcoin-readiness';
import { runForVisitor, VisitorWork } from './visitor-work';

// HACK -- Ordpool: backpressure for the public Esplora proxy
// (`electrs-proxy-middleware.ts`). The limits bound the uncached work in
// flight at the Esplora server (rbitcoin: 15 store-read permits and one heavy
// lane), not the number of visitors: a request beyond its class limit waits
// in a queue for a slot and is refused (503 with Retry-After) only when its
// wait runs out or the queue is full. One client (IP, IPv6 per /64) holds at
// most a small share of a class at a time, so a single spammer waits behind
// its own requests while everyone else is served. The backend's own Esplora
// calls (`esplora-api.ts`, the OTS poller) do not pass the proxy and are not
// counted here; the Esplora server's own limit has to sit above the global
// limits plus what the backend itself needs.
//
// Every value comes from config `ESPLORA_PROXY` (defaults in config.ts).

export type EsploraRouteClass = 'address' | 'tx' | 'block' | 'broadcast';
export const ESPLORA_ROUTE_CLASSES: readonly EsploraRouteClass[] = ['address', 'tx', 'block', 'broadcast'];

export interface ClassLimits {
  /** Requests of the class in flight at the Esplora server at once. */
  concurrency: number;
  /** Of those, at most this many from one client. */
  perClient: number;
  /** Longest wait for a slot before 503. */
  maxWaitMs: number;
  /** Waiting requests beyond this are refused at once (memory guard). */
  maxQueue: number;
}

export interface EsploraProxyLimitsConfig {
  classes: Readonly<Record<EsploraRouteClass, ClassLimits>>;
  retryAfterS: number;
  upstreamTimeoutMs: number;
  statsIntervalMs: number;
}

/** The limits from config `ESPLORA_PROXY`. */
export function esploraProxyLimitsFromConfig(): EsploraProxyLimitsConfig {
  const c = config.ESPLORA_PROXY;
  return {
    classes: {
      address: { concurrency: c.ADDRESS_CONCURRENCY, perClient: c.ADDRESS_PER_CLIENT, maxWaitMs: c.ADDRESS_MAX_WAIT_MS, maxQueue: c.MAX_QUEUE },
      tx: { concurrency: c.TX_CONCURRENCY, perClient: c.TX_PER_CLIENT, maxWaitMs: c.TX_MAX_WAIT_MS, maxQueue: c.MAX_QUEUE },
      block: { concurrency: c.BLOCK_CONCURRENCY, perClient: c.BLOCK_PER_CLIENT, maxWaitMs: c.BLOCK_MAX_WAIT_MS, maxQueue: c.MAX_QUEUE },
      broadcast: { concurrency: c.BROADCAST_CONCURRENCY, perClient: c.BROADCAST_PER_CLIENT, maxWaitMs: c.BROADCAST_MAX_WAIT_MS, maxQueue: c.MAX_QUEUE },
    },
    retryAfterS: c.RETRY_AFTER_S,
    upstreamTimeoutMs: c.UPSTREAM_TIMEOUT_MS,
    statsIntervalMs: c.STATS_LOG_INTERVAL_MS,
  };
}

/** One client's requests may fill at most this part of a class' queue; the rest stays free for everyone else. */
export const QUEUE_SHARE_PER_CLIENT = 1 / 4;

/** Largest `limit` the proxy passes on: 100 on /txs and /txs/chain (the paging UI's largest page); 5000 on /txs/summary, rbitcoin's HISTORY_SUMMARY_MAX_LIMIT and electrs' summary length, so the balance chart covers the same history on either upstream. */
export const MAX_HISTORY_LIMIT = 100;
export const MAX_SUMMARY_LIMIT = 5000;

/** Most txids one `/txs/outspends` may ask for; ordpool.space sends batches of 50 (`transactions-list.component.ts`). */
export const MAX_OUTSPENDS_TXIDS = 50;

/** The route class of a public Esplora request (`reqPath` mount-stripped, no query). */
export function esploraRouteClass(method: string, reqPath: string): EsploraRouteClass {
  if (method === 'POST') { return 'broadcast'; }
  if (reqPath.startsWith('/address') || reqPath.startsWith('/scripthash/')) { return 'address'; }
  if (reqPath.startsWith('/block')) { return 'block'; }
  return 'tx';
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function ipv6Groups(ip: string): string[] | null {
  if (!isIPv6(ip)) { return null; }
  let addr = ip.toLowerCase().split('%')[0];
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = addr.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    addr = addr.slice(0, -v4[0].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const [head, tail] = addr.includes('::') ? addr.split('::') : [addr, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.length === 8 ? groups.map((g) => parseInt(g, 16).toString(16)) : null;
}

/**
 * The client a request is counted for: Cloudflare's `CF-Connecting-IP`
 * (Cloudflare sets it on every request through the tunnel and overwrites a
 * client's own), an IPv6 address by its /64, since one host holds a whole
 * /64. Without the header (a direct local request) the socket address.
 */
export function clientKey(cfConnectingIp: string | string[] | undefined, socketAddress: string | undefined): string {
  const raw = (Array.isArray(cfConnectingIp) ? cfConnectingIp[0] : cfConnectingIp)?.trim() || socketAddress || 'unknown';
  const groups = ipv6Groups(raw);
  if (groups && !(groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff')) {
    return groups.slice(0, 4).join(':') + '::/64';
  }
  if (groups) {
    // IPv4-mapped: count the IPv4 address itself.
    const n = (parseInt(groups[6], 16) << 16) | parseInt(groups[7], 16);
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  return raw;
}

/** A request's place in the limiter: `granted` resolves to a release, or to null when refused or cancelled. */
export interface LimiterTicket {
  granted: Promise<(() => void) | null>;
  /** The client went away: leave the queue, or give back a slot already granted. */
  cancel(): void;
}

interface Waiter {
  client: string;
  since: number;
  grant: (release: (() => void) | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ClassStats {
  granted: number;
  rejectedQueueFull: number;
  rejectedWait: number;
  waitSumMs: number;
  waitMaxMs: number;
}

class ClassState {
  active = 0;
  byClient = new Map<string, number>();
  queue: Waiter[] = [];
  stats: ClassStats = ClassState.emptyStats();

  constructor(readonly limits: ClassLimits) {}

  static emptyStats(): ClassStats {
    return { granted: 0, rejectedQueueFull: 0, rejectedWait: 0, waitSumMs: 0, waitMaxMs: 0 };
  }

  canRun(client: string): boolean {
    return this.active < this.limits.concurrency && (this.byClient.get(client) ?? 0) < this.limits.perClient;
  }

  canWait(client: string): boolean {
    if (this.queue.length >= this.limits.maxQueue) { return false; }
    const share = Math.ceil(this.limits.maxQueue * QUEUE_SHARE_PER_CLIENT);
    return this.queue.filter((w) => w.client === client).length < share;
  }
}

/** Counts in-flight upstream requests per class and client, and queues the rest. */
export class EsploraProxyLimiter<C extends string = EsploraRouteClass> {
  private readonly state: Record<C, ClassState>;
  private gated = 0;

  constructor(limits: Readonly<Record<C, ClassLimits>>) {
    this.state = Object.fromEntries((Object.keys(limits) as C[]).map((cls) => [cls, new ClassState(limits[cls])])) as Record<C, ClassState>;
  }

  acquire(cls: C, client: string): LimiterTicket {
    const s = this.state[cls];
    let release: (() => void) | null = null;
    let waiter: Waiter | null = null;
    const granted = new Promise<(() => void) | null>((resolve) => {
      // Run at once when there is room. Every waiter that could run gets a
      // slot the moment one frees (dispatch), so the queue only holds requests
      // of a full class or of a client at its share; none of them is passed.
      if (s.canRun(client)) {
        release = this.takeFor(s, client, Date.now());
        resolve(release);
        return;
      }
      if (!s.canWait(client)) {
        s.stats.rejectedQueueFull++;
        resolve(null);
        return;
      }
      const w: Waiter = {
        client,
        since: Date.now(),
        grant: (r) => { waiter = null; release = r; resolve(r); },
        timer: setTimeout(() => {
          s.queue = s.queue.filter((q) => q !== w);
          s.stats.rejectedWait++;
          waiter = null;
          resolve(null);
        }, s.limits.maxWaitMs),
      };
      waiter = w;
      s.queue.push(w);
    });
    return {
      granted,
      cancel: () => {
        if (release) { release(); return; }
        const w = waiter;
        if (w) {
          clearTimeout(w.timer);
          s.queue = s.queue.filter((q) => q !== w);
          w.grant(null);
        }
      },
    };
  }

  /** Hand free slots to waiting requests, oldest first, skipping clients at their share. */
  private dispatch(s: ClassState): void {
    for (let i = 0; i < s.queue.length && s.active < s.limits.concurrency;) {
      const w = s.queue[i];
      if (!s.canRun(w.client)) { i++; continue; }
      s.queue.splice(i, 1);
      clearTimeout(w.timer);
      w.grant(this.takeFor(s, w.client, w.since));
    }
  }

  private takeFor(s: ClassState, client: string, since: number): () => void {
    s.active++;
    s.byClient.set(client, (s.byClient.get(client) ?? 0) + 1);
    const waited = Date.now() - since;
    s.stats.granted++;
    s.stats.waitSumMs += waited;
    s.stats.waitMaxMs = Math.max(s.stats.waitMaxMs, waited);
    let done = false;
    return () => {
      if (done) { return; }
      done = true;
      s.active--;
      const left = (s.byClient.get(client) ?? 1) - 1;
      if (left > 0) { s.byClient.set(client, left); } else { s.byClient.delete(client); }
      this.dispatch(s);
    };
  }

  /** Requests of `cls` in flight now. */
  active(cls: C): number { return this.state[cls].active; }

  /** Requests of `cls` waiting now. */
  waiting(cls: C): number { return this.state[cls].queue.length; }

  /** A request refused before taking a slot because the upstream is not ready (rbitcoin-readiness.ts). */
  noteGated(): void { this.gated++; }

  /** One line per period: per class in flight, waiting, granted, refused and wait times, and the requests refused as not ready, since the last line. Resets the period counters. */
  statsLine(): string {
    const parts = (Object.keys(this.state) as C[]).map((cls) => {
      const s = this.state[cls];
      const st = s.stats;
      const avg = st.granted ? Math.round(st.waitSumMs / st.granted) : 0;
      s.stats = ClassState.emptyStats();
      return `${cls} active=${s.active} waiting=${s.queue.length} granted=${st.granted} refused=${st.rejectedQueueFull + st.rejectedWait}`
        + ` (queue full ${st.rejectedQueueFull}, wait ${st.rejectedWait}) wait avg=${avg}ms max=${st.waitMaxMs}ms`;
    });
    const gated = this.gated;
    this.gated = 0;
    return `Esplora proxy: ${parts.join('; ')}; not ready gated=${gated}`;
  }
}

/** Log `limiter.statsLine()` every `intervalMs` (not at all for 0). The timer does not keep the process alive. */
export function startLimiterStatsLog(limiter: EsploraProxyLimiter, intervalMs: number): ReturnType<typeof setInterval> | null {
  if (!intervalMs) { return null; }
  const t = setInterval(() => logger.info(limiter.statsLine()), intervalMs);
  t.unref?.();
  return t;
}

// ---------------------------------------------------------------------------
// The same limits for visitor requests the backend answers by calling Esplora
// itself (block routes, bitmap, content of a transaction outside the mempool,
// the websocket's track-tx, the broadcast log). One shared limiter counts them
// together with the proxy, because all of it lands on the same Esplora server.
// The backend's own loops (mempool sync, indexer, stats, OTS poller) never take
// a slot.

let shared: EsploraProxyLimiter | null = null;

/** The limiter shared by the proxy and the visitor paths, with its journal line. Built from config at first use. */
export function sharedEsploraLimiter(): EsploraProxyLimiter {
  if (!shared) {
    const limits = esploraProxyLimitsFromConfig();
    shared = new EsploraProxyLimiter(limits.classes);
    startLimiterStatsLog(shared, limits.statsIntervalMs);
  }
  return shared;
}

/** No slot of the class became free within its wait. Answer 503 with Retry-After. */
export class EsploraBusyError extends Error {
  constructor(readonly cls: EsploraRouteClass | 'content') {
    super(`${cls} slots busy`);
    this.name = 'EsploraBusyError';
  }
}

/** Run `fn` holding a slot of `cls` for `client`; EsploraBusyError when none became free in time. */
export async function withEsploraSlot<T>(cls: EsploraRouteClass, client: string, fn: () => Promise<T>, limiter: EsploraProxyLimiter = sharedEsploraLimiter()): Promise<T> {
  const release = await limiter.acquire(cls, client).granted;
  if (!release) { throw new EsploraBusyError(cls); }
  try {
    return await runForVisitor(new VisitorWork(), fn);
  } finally {
    release();
  }
}

/**
 * Express middleware for a visitor route whose handler calls Esplora: the
 * handler runs holding a slot of `cls` and the slot is freed when the response
 * closes and no Esplora request of the handler is under way any more. A request
 * that gets no slot in time is 503 with Retry-After; one whose client leaves
 * while waiting leaves the queue.
 */
export function esploraVisitorSlot(cls: EsploraRouteClass, limiter?: EsploraProxyLimiter, retryAfterS?: number): RequestHandler {
  return visitorSlot(cls, true, limiter, retryAfterS);
}

/**
 * The same for a route whose handler asks bitcoind only: it shares the slots of
 * the class, and it is served while Esplora is not ready.
 */
export function coreVisitorSlot(cls: EsploraRouteClass, limiter?: EsploraProxyLimiter): RequestHandler {
  return visitorSlot(cls, false, limiter);
}

function visitorSlot(cls: EsploraRouteClass, asksEsplora: boolean, limiter?: EsploraProxyLimiter, retryAfterS?: number): RequestHandler {
  return (req, res, next) => {
    const l = limiter ?? sharedEsploraLimiter();
    if (asksEsplora && !esploraIsReady()) {
      l.noteGated();
      sendNotReady(res);
      return;
    }
    const ticket = l.acquire(cls, clientKey(req.headers['cf-connecting-ip'], req.socket?.remoteAddress));
    let release: (() => void) | null = null;
    const work = new VisitorWork(undefined, () => res.destroyed);
    res.on('close', () => { if (release) { work.whenIdle(release); } else { ticket.cancel(); } });
    ticket.granted.then((granted) => {
      if (!granted) {
        if (!res.headersSent && !res.destroyed) { sendBusy(res, retryAfterS); }
        return;
      }
      if (res.destroyed || res.writableEnded) { granted(); return; }
      release = granted;
      runForVisitor(work, () => next());
    });
  };
}

/** The 503 of a request that got no Esplora slot in time. */
export function sendBusy(res: Response, retryAfterS: number = esploraProxyLimitsFromConfig().retryAfterS): void {
  res.setHeader('Retry-After', String(retryAfterS));
  res.status(503).type('text/plain').send('busy, retry shortly');
}

const visitor = new AsyncLocalStorage<{ client: string, res: Response }>();

/**
 * Express middleware that records the visitor for the rest of the request, so
 * a helper deep below (`ordpool-tx-fetch.helper.ts`) can take a slot only when
 * it really calls Esplora (a transaction outside the mempool).
 */
export function esploraClientContext(req: Request, res: Response, next: NextFunction): void {
  visitor.run({ client: clientKey(req.headers['cf-connecting-ip'], req.socket?.remoteAddress), res }, () => next());
}

/** The visitor of the current request, or undefined outside one (the backend's own work). */
export function currentEsploraClient(): string | undefined {
  return visitor.getStore()?.client;
}

/** Whether the visitor of the current request has closed the connection. */
export function visitorIsGone(): boolean {
  return visitor.getStore()?.res.destroyed === true;
}

/** The websocket's `track-tx` lookup of a txid outside the mempool: one Esplora read holding a slot of class tx for the connection's visitor. */
export function lookupTrackedTx<T>(client: string, lookup: () => Promise<T>, limiter?: EsploraProxyLimiter): Promise<T> {
  return withEsploraSlot('tx', client, lookup, limiter);
}
