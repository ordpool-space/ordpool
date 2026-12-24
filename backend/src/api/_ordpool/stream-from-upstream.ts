import { Request, Response } from 'express';
import * as http from 'http';
import logger from '../../logger';
import { ClassLimits, clientKey, EsploraProxyLimiter } from './esplora-proxy-limits';

// HACK -- Ordpool: one exchange of a streaming proxy (`recursion-proxy-middleware.ts`,
// `inscription-assets-proxy-middleware.ts`). It lives as long as both of its
// ends do: when the client goes away the upstream request is destroyed, and
// when the upstream breaks off or nothing moves any more both of them end.
// `pipe` alone does neither, it only stops reading.

export type StreamingRoute = 'recursion' | 'assets';

export interface StreamingProxyLimits {
  classes: Readonly<Record<StreamingRoute, ClassLimits>>;
  /**
   * Longest time in which nothing moves, before the upstream's headers and
   * between two chunks: the upstream is silent, or the client does not read on
   * and the buffers between the two are full. Either way the place is given back.
   */
  idleTimeoutMs: number;
  retryAfterS: number;
}

// A recursive inscription may ask for hundreds of small answers at once, so a
// request over the share of its client waits instead of being refused.
const CLASS_LIMITS: ClassLimits = { concurrency: 256, perClient: 32, maxWaitMs: 10_000, maxQueue: 1000 };

export const STREAMING_PROXY_LIMITS: StreamingProxyLimits = {
  classes: { recursion: CLASS_LIMITS, assets: CLASS_LIMITS },
  idleTimeoutMs: 30_000,
  retryAfterS: 2,
};

export interface UpstreamExchange {
  /** Creates the upstream request without ending it. */
  open: () => http.ClientRequest;
  /** The headers the client gets with the upstream's answer. */
  responseHeaders: (upstreamRes: http.IncomingMessage) => http.OutgoingHttpHeaders;
  /** Sent with every answer this process gives itself. */
  ownHeaders?: Readonly<Record<string, string>>;
  /** Names the exchange in the log and in the 502. */
  label: string;
}

/** Answers `res` from upstreams, at most `perClient` at a time for one client. */
export class StreamingProxy {
  readonly limiter: EsploraProxyLimiter<StreamingRoute>;

  constructor(private readonly limits: StreamingProxyLimits = STREAMING_PROXY_LIMITS) {
    this.limiter = new EsploraProxyLimiter(limits.classes);
  }

  stream(route: StreamingRoute, req: Request, res: Response, exchange: UpstreamExchange): void {
    const ticket = this.limiter.acquire(route, clientKey(req.headers['cf-connecting-ip'], req.socket.remoteAddress));
    let upstreamReq: http.ClientRequest | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let over = false;

    const finish = (): void => {
      over = true;
      if (timer) { clearTimeout(timer); }
      upstreamReq?.destroy();
    };
    /** Ends an exchange that cannot go on: with an answer while one can still be sent, otherwise by closing. */
    const giveUp = (status: 502 | 503, text: string): void => {
      if (over) { return; }
      finish();
      if (res.headersSent) {
        res.destroy();
        return;
      }
      for (const [name, value] of Object.entries(exchange.ownHeaders ?? {})) { res.setHeader(name, value); }
      res.setHeader('Cache-Control', 'no-store');
      if (status === 503) { res.setHeader('Retry-After', String(this.limits.retryAfterS)); }
      res.status(status).type('text/plain').send(text);
    };
    const fail = (e: unknown): void => {
      if (over) { return; }
      logger.warn(`${exchange.label} error for ${req.method} ${req.originalUrl}: ${e instanceof Error ? e.message : e}`);
      giveUp(502, `${exchange.label} error`);
    };
    const somethingMoved = (): void => {
      if (timer) { clearTimeout(timer); }
      if (over) { return; }
      timer = setTimeout(() => {
        logger.warn(`${exchange.label}: nothing moved for ${req.method} ${req.originalUrl} in ${this.limits.idleTimeoutMs} ms, the upstream is silent or the client does not read`);
        giveUp(503, 'upstream timeout');
      }, this.limits.idleTimeoutMs);
    };

    res.on('close', () => {
      finish();
      // Gives the slot back, or leaves the queue.
      ticket.cancel();
    });

    void ticket.granted.then((granted) => {
      if (over) { return; }
      if (!granted) {
        giveUp(503, 'busy, retry shortly');
        return;
      }
      somethingMoved();
      try {
        upstreamReq = exchange.open();
        upstreamReq.on('error', fail);
        upstreamReq.on('response', (upstreamRes) => {
          upstreamRes.on('error', fail);
          upstreamRes.on('data', somethingMoved);
          upstreamRes.on('end', () => { if (timer) { clearTimeout(timer); } });
          somethingMoved();
          res.writeHead(upstreamRes.statusCode || 502, exchange.responseHeaders(upstreamRes));
          upstreamRes.pipe(res);
        });
        upstreamReq.end();
      } catch (e) {
        fail(e);
      }
    });
  }
}
