import { Request, Response } from 'express';

// HACK -- Ordpool: a fixed origin 503 on a path nothing else uses. It shows
// what the edge in front of api.ordpool.space (Cloudflare) does with an origin
// 503: whether body, Retry-After and the CORS headers reach the browser
// unchanged. Read-only, touches nothing, never cached.

export const PROBE_UNAVAILABLE_PATH = '/api/v1/ordpool/probe/unavailable';
export const PROBE_UNAVAILABLE_BODY = 'ordpool probe: unavailable on purpose';
export const PROBE_UNAVAILABLE_RETRY_AFTER_S = 10;

export function probeUnavailable(_req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Retry-After', String(PROBE_UNAVAILABLE_RETRY_AFTER_S));
  res.status(503).type('text/plain').send(PROBE_UNAVAILABLE_BODY);
}
