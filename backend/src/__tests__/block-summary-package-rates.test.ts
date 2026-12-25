import type { IEsploraApi } from '../api/bitcoin/esplora-api.interface';
import type { TransactionClassified } from '../mempool.interfaces';

const mockGetTxsForBlock = jest.fn();
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: { $getTxsForBlock: (...a: unknown[]) => mockGetTxsForBlock(...a) },
  bitcoinCoreApi: {},
}));
jest.mock('../database', () => ({ __esModule: true, default: { query: jest.fn(async () => [[]]) } }));
const mockSaveTransactions = jest.fn(async (..._a: unknown[]) => undefined);
const mockFeePercentiles = jest.fn();
jest.mock('../repositories/BlocksSummariesRepository', () => ({
  __esModule: true,
  default: {
    $saveTransactions: (...a: unknown[]) => mockSaveTransactions(...a),
    $getFeePercentilesByBlockId: (...a: unknown[]) => mockFeePercentiles(...a),
  },
}));

import config from '../config';
import blocks from '../api/blocks';
import { calculateGoodBlockCpfp } from '../api/cpfp';
import { saveCpfpDataToCpfpSummary } from '../api/block-processor';
import transactionUtils from '../api/transaction-utils';
import { ORDPOOL_PARSER_FLAG_GENERATION } from '../api/ordpool-parser-flag-version';
import BlocksRepository from '../repositories/BlocksRepository';

const captured: IEsploraApi.Transaction[] = require('./api/test-data/transactions-random.json');

const HASH = 'ab'.repeat(32);
const HEIGHT = 900_000;
const PERCENTILES = [1, 2, 3, 4, 5, 6, 7];

/**
 * A block of captured transactions as Esplora answers them, with the second
 * one spending the first: a parent at 1.06 sat/vB whose child pays for it.
 */
function blockTxs(): IEsploraApi.Transaction[] {
  const [, parent, child, alone] = captured.map(({ txid, version, locktime, vin, vout, size, weight, fee, status }) =>
    structuredClone({ txid, version, locktime, vin, vout, size, weight, fee, status }) as IEsploraApi.Transaction);
  child.vin[0].txid = parent.txid;
  child.vin[0].vout = 0;
  const coinbase = structuredClone(alone);
  coinbase.txid = 'cb'.repeat(32);
  coinbase.fee = 0;
  coinbase.vin = [{ ...coinbase.vin[0], txid: '00'.repeat(32), vout: 0xffffffff, is_coinbase: true }];
  return [coinbase, parent, child, alone];
}

/** The rates the one stored summary carries, in block order without the coinbase. */
function storedRates(): (number | undefined)[] {
  expect(mockSaveTransactions).toHaveBeenCalledTimes(1);
  const [height, hash, transactions] = mockSaveTransactions.mock.calls[0] as [number, string, TransactionClassified[]];
  expect([height, hash]).toEqual([HEIGHT, HASH]);
  return transactions.slice(1).map(tx => tx.rate);
}

function expectPackageRates(rates: (number | undefined)[]): void {
  const [, parent, child, alone] = blockTxs();
  // makeBlockTemplate counts each tx in whole vbytes
  const vsize = (tx: IEsploraApi.Transaction): number => Math.ceil(tx.weight / 4);
  const packageRate = (parent.fee + child.fee) / (vsize(parent) + vsize(child));
  expect(parent.fee / vsize(parent)).toBeLessThan(packageRate);
  expect(rates[0]).toBeCloseTo(packageRate, 6);
  expect(rates[1]).toBeCloseTo(packageRate, 6);
  expect(rates[2]).toBeCloseTo(alone.fee / vsize(alone), 6);
}

describe('a block summary stored without CPFP data carries package rates', () => {
  const before = { ...config.MEMPOOL };
  beforeEach(() => {
    Object.assign(config.MEMPOOL, { ENABLED: true, NETWORK: 'mainnet', BACKEND: 'esplora', BLOCKS_SUMMARIES_INDEXING: true, INDEXING_BLOCKS_AMOUNT: -1 });
    config.DATABASE.ENABLED = true;
    mockGetTxsForBlock.mockReset().mockImplementation(async () => blockTxs());
    mockSaveTransactions.mockClear();
    mockFeePercentiles.mockReset().mockResolvedValueOnce(null).mockResolvedValue(PERCENTILES);
  });
  afterEach(() => { Object.assign(config.MEMPOOL, before); jest.restoreAllMocks(); });

  test('when the summary itself is asked for', async () => {
    const answered = await blocks.$getStrippedBlockTransactions(HASH, true, true, undefined, HEIGHT);
    expectPackageRates(storedRates());
    expect(answered.slice(1).map(tx => tx.rate)).toEqual(storedRates());
    expect(mockGetTxsForBlock).toHaveBeenCalledWith(HASH, true);
  });

  test('the stored version is the one of the flags, with CPFP data at hand and without', async () => {
    const txs = blockTxs().map(tx => transactionUtils.extendMempoolTransaction(tx));
    const cpfp = saveCpfpDataToCpfpSummary(txs, calculateGoodBlockCpfp(HEIGHT, txs, []));
    const answered = await blocks.$getStrippedBlockTransactions(HASH, true, true, cpfp, HEIGHT);
    expect(answered).toHaveLength(4);
    await blocks.$getStrippedBlockTransactions(HASH, true, true, undefined, HEIGHT);
    expect(mockSaveTransactions.mock.calls.map(([height, hash, , version]) => [height, hash, version])).toEqual([
      [HEIGHT, HASH, ORDPOOL_PARSER_FLAG_GENERATION],
      [HEIGHT, HASH, ORDPOOL_PARSER_FLAG_GENERATION],
    ]);
  });

  test('when a bulk block query fills in missing fee percentiles', async () => {
    jest.spyOn(blocks, '$indexBlockByHeight').mockResolvedValue({ id: HASH, height: HEIGHT, stale: false, extras: { pool: {}, feeRange: PERCENTILES } } as any);
    jest.spyOn(BlocksRepository, '$updateFeeAmounts').mockResolvedValue(undefined);
    await blocks.$getBlocksBetweenHeight(HEIGHT, HEIGHT);
    expectPackageRates(storedRates());
    expect(mockGetTxsForBlock).toHaveBeenCalledWith(HASH, false);
  });

  test('when a block row without fee percentiles is read', async () => {
    jest.spyOn(BlocksRepository, '$updateFeeAmounts').mockResolvedValue(undefined);
    const row = { id: HASH, height: HEIGHT, stale: false, medianFeeAmt: null, feePercentiles: null, feeRange: '[]', coinbaseAddresses: '[]' };
    const block = await (BlocksRepository as any).formatDbBlockIntoExtendedBlock(row);
    expectPackageRates(storedRates());
    expect(block.extras.medianFeeAmt).toBe(PERCENTILES[3]);
    expect(mockSaveTransactions.mock.calls[0][3]).toBe(ORDPOOL_PARSER_FLAG_GENERATION);
    expect(mockGetTxsForBlock).toHaveBeenCalledWith(HASH, false);
  });
});
