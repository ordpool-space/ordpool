import * as http from 'http';
import { AddressInfo } from 'net';
import WebSocket from 'ws';
import config from '../config';
import { WEBSOCKET_LIMITS_DEFAULTS, WEBSOCKET_TRY_AGAIN_LATER, WebsocketConnectionLimiter } from '../api/_ordpool/websocket-connection-limits';
import websocketHandler from '../api/websocket-handler';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));

describe('WebsocketConnectionLimiter', () => {
  test('the defaults', () => {
    expect(WEBSOCKET_LIMITS_DEFAULTS).toEqual({ MAX_CONNECTIONS: 10000, MAX_PER_CLIENT: 50, MAX_BUFFERED_BYTES: 1_000_000 });
    expect(config.WEBSOCKET_LIMITS).toEqual(WEBSOCKET_LIMITS_DEFAULTS);
  });

  test('a client beyond its share is refused, another client is not; a release frees once', () => {
    const l = new WebsocketConnectionLimiter(10, 2);
    const a1 = l.admit('a');
    const a2 = l.admit('a');
    expect(l.admit('a')).toBeNull();
    expect(l.admit('b')).not.toBeNull();
    expect([l.open(), l.openFor('a'), l.openFor('b')]).toEqual([3, 2, 1]);
    a1!(); // why: admitted above
    a1!(); // why: admitted above
    expect([l.open(), l.openFor('a')]).toEqual([2, 1]);
    expect(l.admit('a')).not.toBeNull();
    a2!(); // why: admitted above
    expect(l.takeRefused()).toBe(1);
    expect(l.takeRefused()).toBe(0);
  });

  test('the global limit refuses every client', () => {
    const l = new WebsocketConnectionLimiter(2, 5);
    l.admit('a');
    l.admit('b');
    expect(l.admit('c')).toBeNull();
    expect(l.takeRefused()).toBe(1);
  });
});

describe('the websocket handler enforces the share per client', () => {
  let server: http.Server;
  let url: string;
  const open: WebSocket[] = [];

  beforeAll(async () => {
    server = http.createServer();
    const wss = new WebSocket.Server({ server });
    websocketHandler.addWebsocketServer(wss);
    websocketHandler.setupConnectionHandling();
    // Bound to 127.0.0.1 itself: on macOS a dual-stack server can share its port number with any process listening on 127.0.0.1, which then takes the connections.
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const ws of open) { ws.terminate(); }
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(undefined)));
  });

  // The server's own count of admitted connections: the state each step waits
  // on, instead of a time after which a connection is taken as kept.
  const limiter = (): WebsocketConnectionLimiter => (websocketHandler as unknown as { connectionLimiter: WebsocketConnectionLimiter }).connectionLimiter;
  const closeCodes = new Map<WebSocket, number>();
  const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
  async function until(cond: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 100_000 && !cond(); i++) { await turn(); }
    if (!cond()) { throw new Error(`not reached: ${what}`); }
  }

  /** Connect as `ip`; resolves once the handshake is done. A close code, if the server sends one, lands in `closeCodes`. */
  function connect(ip: string): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { 'cf-connecting-ip': ip } });
      open.push(ws);
      ws.on('open', () => resolve(ws));
      ws.on('close', (code) => { closeCodes.set(ws, code); });
      ws.on('error', reject);
    });
  }

  test(`connection ${WEBSOCKET_LIMITS_DEFAULTS.MAX_PER_CLIENT + 1} of one client is closed with 1013, another client still connects; a closed one frees its place`, async () => {
    const MAX = WEBSOCKET_LIMITS_DEFAULTS.MAX_PER_CLIENT;
    const own = await Promise.all(Array.from({ length: MAX }, () => connect('203.0.113.50')));
    await until(() => limiter().openFor('203.0.113.50') === MAX, 'every connection of the client admitted');
    expect(own.every((ws) => !closeCodes.has(ws))).toBe(true);

    const extra = await connect('203.0.113.50');
    await until(() => closeCodes.has(extra), 'the connection over the share closed');
    expect(closeCodes.get(extra)).toBe(WEBSOCKET_TRY_AGAIN_LATER);
    expect(limiter().openFor('203.0.113.50')).toBe(MAX);

    const other = await connect('198.51.100.50');
    await until(() => limiter().openFor('198.51.100.50') === 1, 'the other client admitted');
    expect(closeCodes.has(other)).toBe(false);

    const first = own[0];
    await new Promise<void>((r) => { first.once('close', () => r()); first.close(); });
    await until(() => limiter().openFor('203.0.113.50') === MAX - 1, 'the closed connection released');
    const again = await connect('203.0.113.50');
    await until(() => limiter().openFor('203.0.113.50') === MAX, 'the new connection admitted');
    expect(closeCodes.has(again)).toBe(false);
  });
});
});
