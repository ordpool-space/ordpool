import * as http from 'http';

/**
 * A server for `app` listening on 127.0.0.1, for supertest (`request(await
 * loopback(app))`). supertest's own server listens dual-stack and connects to
 * 127.0.0.1; on macOS any other process (or test file) listening on
 * 127.0.0.1 with the same port number takes those connections. A server bound
 * to 127.0.0.1 itself cannot share its port. One server per app, unref'd so it
 * never keeps jest alive.
 */
const servers = new WeakMap<object, Promise<http.Server>>();

export function loopback(app: http.RequestListener): Promise<http.Server> {
  let server = servers.get(app);
  if (!server) {
    server = new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => { s.unref(); resolve(s); });
    });
    servers.set(app, server);
  }
  return server;
}
