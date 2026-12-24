import express from 'express';
import * as http from 'http';
import { AddressInfo } from 'net';

jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() } }));

import bitcoinRoutes from '../api/bitcoin/bitcoin.routes';
import blocks from '../api/blocks';
import { Common } from '../api/common';
import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import { runForVisitor, VisitorWork } from '../api/_ordpool/visitor-work';
import { sharedEsploraLimiter } from '../api/_ordpool/esplora-proxy-limits';
import config from '../config';

jest.mock('../api/_ordpool/rbitcoin-readiness', () => ({ ...jest.requireActual('../api/_ordpool/rbitcoin-readiness'), esploraIsReady: () => true }));

const block = (height: number): any => ({ id: `hash ${height}`, height, extras: { pool: {}, feePercentiles: [], feeRange: [] } });
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) { throw new Error(`not reached: ${what}`); }
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('the block routes', () => {
  let server: http.Server;
  let byHeight: jest.SpyInstance;
  beforeAll(async () => {
    const app = express();
    bitcoinRoutes.initRoutes(app);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    (blocks as any).currentBlockHeight = 1000;
    config.MEMPOOL.MAX_BLOCKS_BULK_QUERY = 10;
    jest.spyOn(Common, 'indexingEnabled').mockReturnValue(true);
    jest.spyOn(Common, 'blocksSummariesIndexingEnabled').mockReturnValue(false);
  });
  afterAll(() => new Promise((r) => { jest.restoreAllMocks(); server.closeAllConnections(); server.close(r); }));
  beforeEach(() => { byHeight = jest.spyOn(blocks, '$indexBlockByHeight'); });
  afterEach(() => byHeight.mockRestore());

  const get = (path: string, onAnswer: (body: string) => void): http.ClientRequest => {
    const req = http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: config.MEMPOOL.API_URL_PREFIX + path }, (res) => {
      let body = '';
      res.on('data', (c) => body += c);
      res.on('end', () => onAnswer(body));
    });
    req.on('error', () => undefined);
    return req;
  };

  test.each([['blocks/900', 15], ['blocks-bulk/891/900', 10]])('%s asks for every block', async (path, count) => {
    byHeight.mockImplementation(async (height) => block(height));
    expect(JSON.parse(await new Promise<string>((r) => { get(path, r); }))).toHaveLength(count);
    expect(byHeight).toHaveBeenCalledTimes(count);
  });

  test.each(['blocks/900', 'blocks-bulk/891/900'])('%s asks for no further block once the connection is closed', async (path) => {
    let answer!: () => void;
    byHeight.mockImplementationOnce((height) => new Promise((r) => { answer = () => r(block(height)); })).mockImplementation(async (height) => block(height));
    const req = get(path, () => undefined);
    await until(() => byHeight.mock.calls.length === 1, 'the first block');
    req.destroy();
    await until(() => sharedEsploraLimiter().active('block') === 0, 'the slot is free');
    answer();
    await new Promise((r) => setTimeout(r, 50));
    expect(byHeight).toHaveBeenCalledTimes(1);
  });
});

describe('one old block for several visitors at the same time', () => {
  const visitor = <T>(fn: () => Promise<T>): Promise<T> => runForVisitor(new VisitorWork(), fn);
  const slowly = <T>(value: T) => async (): Promise<T> => { await new Promise((r) => setTimeout(r, 10)); return value; };
  afterEach(() => jest.restoreAllMocks());

  test('is indexed once, by hash or by height', async () => {
    jest.spyOn(Common, 'indexingEnabled').mockReturnValue(false);
    jest.spyOn(bitcoinApi, '$getBlockHash').mockResolvedValue('hash 5');
    const index = jest.spyOn(blocks, '$indexBlock').mockImplementation(slowly(block(5)));
    const result = await Promise.all([visitor(() => blocks.$getBlock('hash 5')), visitor(() => blocks.$getBlock('hash 5')), visitor(() => blocks.$indexBlockByHeight(5))]);
    expect(result).toEqual([block(5), block(5), block(5)]);
    expect(index).toHaveBeenCalledTimes(1);
  });

  test('is evaluated once, and the own work of the backend evaluates for itself', async () => {
    const evaluate = jest.spyOn(blocks as any, '$readStrippedBlockTransactions').mockImplementation(slowly([]));
    await Promise.all([visitor(() => blocks.$getStrippedBlockTransactions('a')), visitor(() => blocks.$getStrippedBlockTransactions('a'))]);
    expect(evaluate).toHaveBeenCalledTimes(1);
    await Promise.all([blocks.$getStrippedBlockTransactions('a', true, true), visitor(() => blocks.$getStrippedBlockTransactions('a')), blocks.$getStrippedBlockTransactions('a')]);
    expect(evaluate).toHaveBeenCalledTimes(4);
  });
});
