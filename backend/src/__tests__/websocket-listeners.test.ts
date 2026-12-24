import * as http from 'http';
import * as net from 'net';
import WebSocket from 'ws';
import websocketHandler from '../api/websocket-handler';
import config from '../config';
import { WebsocketConnectionLimiter, WEBSOCKET_CLOSE_GRACE_MS } from '../api/_ordpool/websocket-connection-limits';

/**
 * Real:   websocket-handler.ts, ws, http and tcp on 127.0.0.1
 * Faked:  the logger, the share (1 connection per client)
 * Proves: what a second client sends does not touch the first, and its connection ends in time
 */
jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let server: http.Server;
let port: number;
let first: WebSocket;
const received: string[] = [];

beforeAll(async () => {
  (websocketHandler as any).connectionLimiter = new WebsocketConnectionLimiter(100, 1);
  server = http.createServer();
  websocketHandler.addWebsocketServer(new WebSocket.Server({ server, maxPayload: websocketHandler.MAX_MESSAGE_SIZE }));
  websocketHandler.setupConnectionHandling();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as net.AddressInfo).port;
  first = new WebSocket(`ws://127.0.0.1:${port}`);
  first.on('message', (m) => received.push(m.toString()));
  await new Promise<void>((r) => first.once('open', () => r()));
});
afterAll(async () => {
  first.terminate();
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(undefined)));
});

/** A client on plain tcp: the handshake, then `bytes`, and no answer to a close. */
async function rawClient(bytes: Buffer): Promise<{ status: string; endedAfter: Promise<number> }> {
  const socket = net.connect(port, '127.0.0.1');
  let head = '';
  const started = Date.now();
  const endedAfter = new Promise<number>((r) => socket.once('close', () => r(Date.now() - started)));
  socket.on('error', () => undefined);
  socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await new Promise<void>((r) => socket.on('data', (d) => { head += d.toString('latin1'); if (head.includes('\r\n\r\n')) { r(); } }));
  socket.write(bytes);
  return { status: head.split('\r\n')[0], endedAfter };
}

/** A masked text frame of `length` bytes. */
function frame(length: number): Buffer {
  const header = Buffer.alloc(14);
  header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(length), 2);
  return Buffer.concat([header, Buffer.alloc(length)]);
}

async function firstStillServed(): Promise<void> {
  const before = received.length;
  first.send(JSON.stringify({ action: 'ping' }));
  for (let i = 0; i < 200 && received.length === before; i++) { await wait(10); }
  expect(received.slice(before)).toEqual(['{"pong": true}']);
  expect(first.readyState).toBe(WebSocket.OPEN);
}

test.each<[string, Buffer]>([
  ['a frame above the payload limit', frame(config.MEMPOOL.MAX_MESSAGE_SIZE + 1)],
  ['a frame with reserved bits set', Buffer.from([0xf1, 0x80, 0, 0, 0, 0])],
  ['an unmasked frame', Buffer.from([0x81, 0x01, 0x41])],
  ['an unknown opcode', Buffer.from([0x83, 0x80, 0, 0, 0, 0])],
])('the first client is still served after a second one sends %s', async (_name, bytes) => {
  const second = await rawClient(bytes);
  expect(second.status).toBe('HTTP/1.1 101 Switching Protocols');
  await wait(200);
  await firstStillServed();
});

test('a second connection that leaves the close unanswered ends after WEBSOCKET_CLOSE_GRACE_MS', async () => {
  const second = await rawClient(Buffer.alloc(0));
  const ms = await second.endedAfter;
  expect(ms).toBeGreaterThan(WEBSOCKET_CLOSE_GRACE_MS - 500);
  expect(ms).toBeLessThan(WEBSOCKET_CLOSE_GRACE_MS + 2000);
  await firstStillServed();
});
