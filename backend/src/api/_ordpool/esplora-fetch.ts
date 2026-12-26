import * as http from 'http';
import config from '../../config';
import { fetchForCaller, firstOf } from './visitor-work';
import { closeEsploraGateOnSocketGone, esploraIsReady, EsploraNotReadyError } from './rbitcoin-readiness';

/**
 * Where the backend reaches the Esplora server: a unix socket when
 * `ESPLORA.UNIX_SOCKET_PATH` is set, otherwise `ESPLORA.REST_API_URL` over TCP.
 *
 * The socket is the only listener on which an Esplora server such as
 * rbitcoin serves the `/internal/*` routes, and such a server listens on one
 * of the two, not both. Every caller of Esplora in our code therefore follows
 * the same setting `esplora-api.ts` already follows.
 */
export interface EsploraTarget {
  baseUrl: string;
  socketPath: string | null;
}

export function esploraTarget(): EsploraTarget {
  return {
    baseUrl: (config.ESPLORA.REST_API_URL || 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    socketPath: config.ESPLORA.UNIX_SOCKET_PATH || null,
  };
}

function toHeaderRecord(headers: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => { out[key] = value; });
  return out;
}

/**
 * A `fetch` that sends a request to the Esplora base URL over the unix socket
 * when one is configured, and every other request to the global `fetch`.
 * Calendar servers and other outside hosts keep going over the network, so a
 * caller that fetches both can use this one function for both.
 *
 * Over the socket the request path is the part of the URL after the base URL,
 * as electrs and rbitcoin route it. The abort signal is honoured. While the
 * socket server is not ready (`rbitcoin-readiness.ts`) such a request rejects
 * with `EsploraNotReadyError` and is not sent. A request that finds no server
 * on the socket closes the gate (`closeOnSocketGone`) and rejects the same way.
 */
export function makeEsploraFetch(
  target: EsploraTarget,
  globalFetch: typeof fetch = fetch,
  isReady: () => boolean = esploraIsReady,
  closeOnSocketGone: (e: unknown) => boolean = closeEsploraGateOnSocketGone,
): typeof fetch {
  const { baseUrl, socketPath } = target;
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!socketPath || !(url === baseUrl || url.startsWith(baseUrl + '/'))) {
      return globalFetch(input, init);
    }
    if (!isReady()) {
      return Promise.reject(new EsploraNotReadyError());
    }
    const path = url.slice(baseUrl.length) || '/';
    return new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      const req = http.request({
        socketPath,
        path,
        method: init?.method || 'GET',
        headers: { host: 'localhost', ...toHeaderRecord(init?.headers) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) { value.forEach((v) => headers.append(key, v)); } else if (value !== undefined) { headers.set(key, value); }
          }
          const status = res.statusCode || 502;
          // A Response with a null-body status (204, 304) must not carry a body.
          const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers }));
        });
        res.on('error', reject);
      });
      const onAbort = () => req.destroy(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal?.removeEventListener('abort', onAbort));
      req.on('error', (e) => reject(closeOnSocketGone(e) ? new EsploraNotReadyError() : e));
      if (init?.body !== undefined && init.body !== null) {
        req.write(typeof init.body === 'string' ? init.body : Buffer.from(init.body as ArrayBuffer));
      }
      req.end();
    });
  };
}

/** The production instance: the configured Esplora target, the global `fetch` for everything else, with a deadline for a visitor. */
export function esploraFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  return fetchForCaller((signal) =>
    makeEsploraFetch(esploraTarget())(input, signal ? { ...init, signal: firstOf(init?.signal, signal) } : init));
}
