import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));
jest.mock('../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: { getTxOut: jest.fn() } }));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: () => ({}) } }));

import bitcoinClient from '../api/bitcoin/bitcoin-client';
import bitcoinRoutes from '../api/bitcoin/bitcoin.routes';
import { sharedEsploraLimiter } from '../api/_ordpool/esplora-proxy-limits';
import config from '../config';

const getTxOut = bitcoinClient.getTxOut as unknown as jest.Mock;
const TXOUT = { value: 0.00000546, scriptPubKey: { hex: '6a', asm: '', type: 'nulldata' } };

describe('POST /prevouts', () => {
  let server: http.Server;
  let port: number;
  beforeAll(async () => {
    const app = express().use(express.json());
    bitcoinRoutes.initRoutes(app);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  beforeEach(() => getTxOut.mockReset());

  const outpoints = Array.from({ length: 100 }, (_, vout) => ({ txid: 'ab'.repeat(32), vout }));
  function post(onAnswer: (body: string) => void): http.ClientRequest {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `${config.MEMPOOL.API_URL_PREFIX}prevouts`, headers: { 'content-type': 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => body += c);
      res.on('end', () => onAnswer(body));
    });
    req.on('error', () => undefined);
    req.end(JSON.stringify(outpoints));
    return req;
  }
  async function until(cond: () => boolean, what: string): Promise<void> {
    const end = Date.now() + 5000;
    while (!cond()) {
      if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  test('asks bitcoind once per outpoint', async () => {
    getTxOut.mockResolvedValue(TXOUT);
    const body = await new Promise<string>((r) => { post(r); });
    expect(JSON.parse(body)).toHaveLength(100);
    expect(JSON.parse(body)[99]).toMatchObject({ prevout: { value: 546, scriptpubkey: '6a' }, unconfirmed: false });
    expect(getTxOut).toHaveBeenCalledTimes(100);
  });

  test('stops asking when the connection closes', async () => {
    let answer!: (t: unknown) => void;
    getTxOut.mockReturnValueOnce(new Promise((r) => { answer = r; })).mockResolvedValue(TXOUT);
    const req = post(() => undefined);
    await until(() => getTxOut.mock.calls.length === 1, 'the first question');
    req.destroy();
    await until(() => sharedEsploraLimiter().active('tx') === 0, 'the slot is free');
    answer(TXOUT);
    await new Promise((r) => setTimeout(r, 50));
    expect(getTxOut).toHaveBeenCalledTimes(1);
  });
});
