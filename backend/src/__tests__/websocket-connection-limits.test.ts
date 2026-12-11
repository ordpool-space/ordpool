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

  /** Connect as `ip`; resolves with the close code if the server closes within the wait, or 'open'. */
  function connect(ip: string): Promise<number | 'open'> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { 'cf-connecting-ip': ip } });
      open.push(ws);
      ws.on('open', () => { setTimeout(() => resolve('open'), 150); });
      ws.on('close', (code) => resolve(code));
      ws.on('error', reject);
    });
  }

  test(`connection ${WEBSOCKET_LIMITS_DEFAULTS.MAX_PER_CLIENT + 1} of one client is closed with 1013, another client still connects; a closed one frees its place`, async () => {
    const own = await Promise.all(Array.from({ length: WEBSOCKET_LIMITS_DEFAULTS.MAX_PER_CLIENT }, () => connect('203.0.113.50')));
    expect(own.every((r) => r === 'open')).toBe(true);
    expect(await connect('203.0.113.50')).toBe(WEBSOCKET_TRY_AGAIN_LATER);
    expect(await connect('198.51.100.50')).toBe('open');

    const first = open[0];
    await new Promise<void>((r) => { first.once('close', () => r()); first.close(); });
    await new Promise((r) => setTimeout(r, 100));
    expect(await connect('203.0.113.50')).toBe('open');
  });
});
