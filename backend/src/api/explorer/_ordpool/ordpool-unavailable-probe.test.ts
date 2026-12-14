import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';
import { ordpoolCors, corsDecision } from '../../../ordpool-cors-middleware';
import { PROBE_UNAVAILABLE_BODY, PROBE_UNAVAILABLE_PATH, PROBE_UNAVAILABLE_RETRY_AFTER_S, probeUnavailable } from './ordpool-unavailable-probe';

// The probe is a fixed origin 503 on a path nothing else uses: it shows what
// the edge (Cloudflare) does with an origin 503, body and headers.
describe('the unavailable probe', () => {
  test('answers 503 with its body, Retry-After, no-store and the CORS headers of the path', async () => {
    const app = express();
    app.use(ordpoolCors);
    app.get(PROBE_UNAVAILABLE_PATH, probeUnavailable);
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    try {
      const origin = 'https://ordpool.space';
      const r = await new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}${PROBE_UNAVAILABLE_PATH}`, { headers: { origin } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
        }).on('error', reject);
      });
      expect(PROBE_UNAVAILABLE_PATH).toBe('/api/v1/ordpool/probe/unavailable');
      expect(r.status).toBe(503);
      expect(r.body).toBe(PROBE_UNAVAILABLE_BODY);
      expect(PROBE_UNAVAILABLE_BODY).toBe('ordpool probe: unavailable on purpose');
      expect(r.headers['retry-after']).toBe(String(PROBE_UNAVAILABLE_RETRY_AFTER_S));
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(r.headers['access-control-allow-origin']).toBe(corsDecision(PROBE_UNAVAILABLE_PATH, origin).allowOrigin);
      expect(r.headers['access-control-allow-origin']).toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
