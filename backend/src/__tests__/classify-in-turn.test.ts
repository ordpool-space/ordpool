export {}; // a module, so that its names stay its own

jest.unmock('../api/mempool');
jest.mock('../logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn(), isEnabled: () => false, tags: {} } }));
jest.mock('../api/transaction-utils', () => ({
  __esModule: true,
  default: {
    $getMempoolTransactionsExtended: jest.fn(async (txids: string[]) => txids.map((txid) => ({ txid, vsize: 100, weight: 400, fee: 100, effectiveFeePerVsize: 1, vin: [], vout: [], status: { confirmed: false } }))),
    checkSigopsBIP54: jest.fn(() => true),
    extendMempoolTransaction: jest.fn((t) => t),
    txidToOrdering: jest.fn(() => 1),
  },
}));

// The module graph starts timers at import time.
jest.useFakeTimers();
/* eslint-disable @typescript-eslint/no-var-requires */
const { DigitalArtifactAnalyserService } = require('ordpool-parser');
const mempool: typeof import('../api/mempool').default = require('../api/mempool').default;
const mempoolBlocks = require('../api/mempool-blocks').default;
const blocks = require('../api/blocks').default;
const { Common } = require('../api/common');
const bitcoinApi = require('../api/bitcoin/bitcoin-api-factory').default;
const logger = require('../logger').default;
/* eslint-enable @typescript-eslint/no-var-requires */

const tx = (txid: string): any => ({ txid, vsize: 100, weight: 400, fee: 100, effectiveFeePerVsize: 1, vin: [], vout: [], status: { confirmed: false } });
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) { await Promise.resolve(); } };

describe('the parser pauses while it reads a transaction', () => {
  let started: string[];
  let finish: Array<() => void>;

  beforeEach(() => {
    started = [];
    finish = [];
    jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransaction').mockImplementation((...args: unknown[]) => new Promise((resolve) => {
      const [{ txid }, flags] = args as [{ txid: string }, bigint];
      started.push(txid);
      finish.push(() => resolve(flags | (1n << 60n)));
    }));
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  test.each<[string, (txs: any[]) => Promise<any[]>]>([
    ['the transactions of a block', (txs) => Common.classifyTransactions(txs, 100)],
    ['the summary of a block', (txs) => blocks.$getStrippedBlockTransactions('ab'.repeat(32), true, true, { transactions: txs, clusters: [], version: 1 }, 100)],
    ['a projected block', async (txs) => (await mempoolBlocks.dataToMempoolBlocks(txs.map((t) => t.txid), txs, 1, 4, 1)).transactions],
  ])('%s: one after another, in their order', async (_name, classify) => {
    const result = classify([tx('a'), tx('b'), tx('c')]);
    for (const expected of [['a'], ['a', 'b'], ['a', 'b', 'c']]) {
      await settle();
      expect(started).toEqual(expected);
      finish[expected.length - 1]();
    }
    const classified = await result;
    expect(classified.map((t) => t.txid)).toEqual(['a', 'b', 'c']);
    for (const t of classified) { expect(BigInt(t.flags) & (1n << 60n)).toBe(1n << 60n); }
  });

  test('a transaction is in the mempool once its flags are known', async () => {
    const update = mempool.$updateMempool(['d', 'e'], null, [], -1, 1000);
    await settle();
    expect([started, Object.keys(mempool.getMempool())]).toEqual([['d'], []]);
    finish[0]();
    await settle();
    expect([started, Object.keys(mempool.getMempool())]).toEqual([['d', 'e'], ['d']]);
    expect(BigInt(mempool.getMempool()['d'].flags as string) & (1n << 60n)).toBe(1n << 60n);
    finish[1]();
    await update;
    expect(Object.keys(mempool.getMempool())).toEqual(['d', 'e']);
  });

  test.each([
    ['one by one', () => mempool.$updateMempool(['f', 'g'], null, [], -1, 1000)],
    ['in bulk', () => mempool.$reloadMempool(2)],
    ['from the saved mempool', () => mempool.$setMempool({ f: tx('f'), g: tx('g') })],
  ])('a transaction that cannot be classified joins without flags, the others with theirs: %s', async (_name, load) => {
    for (const txid of Object.keys(mempool.getMempool())) { delete mempool.getMempool()[txid]; }
    mempool['mempoolCacheKeys'].clear();
    // The first page, then an empty one; the reload asks for a page again as long as it cannot take it in.
    const pages = jest.spyOn(bitcoinApi, '$getAllMempoolTransactions').mockImplementation(async (last?: unknown) => last || pages.mock.calls.length > 5 ? [] : [tx('f'), tx('g')]);
    logger.warn.mockClear();
    const nonStandard = jest.spyOn(Common, 'isNonStandard').mockImplementation((t: any) => { if (t.txid === 'f') { throw new Error('unreadable'); } return false; });
    (DigitalArtifactAnalyserService.analyseTransaction as jest.Mock).mockImplementation(async (_t: unknown, flags: bigint) => flags | (1n << 60n));

    await load();
    const cache = mempool.getMempool();
    expect(Object.keys(cache)).toEqual(['f', 'g']);
    expect(cache['f'].flags).toBeUndefined();
    expect(BigInt(cache['g'].flags as string) & (1n << 60n)).toBe(1n << 60n);
    expect(logger.warn.mock.calls.flat()).toEqual(['Transaction f joins the mempool without flags: unreadable']);

    await mempool.$updateMempool(['f', 'g', 'h'], null, [], -1, 1000);
    expect(Object.keys(cache)).toEqual(['f', 'g', 'h']);
    // No flags, not "0": the next classification computes them.
    nonStandard.mockReturnValue(false);
    expect(BigInt(await Common.getTransactionFlags(cache['f'])) & (1n << 60n)).toBe(1n << 60n);
  });
});
