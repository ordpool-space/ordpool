const mockSaveStats = jest.fn(async () => undefined);
jest.mock('../repositories/OrdpoolBlocksRepository', () => ({
  __esModule: true,
  default: { saveBlockOrdpoolStatsInDatabase: (...a: unknown[]) => mockSaveStats(...a) },
  ORDPOOL_BLOCK_DB_FIELDS: '',
}));
const mockQuery = jest.fn(async () => [{}]);
jest.mock('../database', () => ({ __esModule: true, default: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn(), tags: { mining: 'Mining' } },
}));

jest.mock('../repositories/PoolsRepository', () => ({ __esModule: true, default: { $getPoolByUniqueId: async () => ({ id: 1, uniqueId: 0, name: 'Unknown', slug: 'unknown' }) } }));

import logger from '../logger';
import BlocksRepository from '../repositories/BlocksRepository';

/** A block as $saveBlockInDatabase reads it; only `stale` differs between the cases. */
function block(stale: boolean): any {
  return {
    id: 'ab'.repeat(32), height: 900_000, timestamp: 1_780_000_000, size: 1, weight: 4, tx_count: 1,
    difficulty: 1, version: 1, bits: 1, nonce: 1, merkle_root: '00', previousblockhash: '00', mediantime: 1, stale,
    extras: {
      coinbaseRaw: '', pool: { id: 1, name: 'Unknown', slug: 'unknown' }, totalFees: 0, feeRange: [], medianFee: 0,
      reward: 0, avgFee: 0, avgFeeRate: 0, coinbaseAddress: null, coinbaseAddresses: [], coinbaseSignature: '',
      coinbaseSignatureAscii: '', avgTxSize: 0, totalInputs: 0, totalOutputs: 0, totalOutputAmt: 0, medianFeeAmt: 0,
      feePercentiles: [], segwitTotalTxs: 0, segwitTotalSize: 0, segwitTotalWeight: 0, header: '', utxoSetChange: 0,
      utxoSetSize: null, totalInputAmt: null, firstSeen: null, ordpoolStats: { marker: 'stats' },
    },
  };
}

describe('$saveBlockInDatabase and the ordpool stats', () => {
  beforeEach(() => { mockSaveStats.mockClear(); mockQuery.mockClear(); (logger.err as jest.Mock).mockClear(); });
  afterEach(() => { expect(logger.err).not.toHaveBeenCalled(); });

  test('a best-chain block writes its ordpool stats', async () => {
    await BlocksRepository.$saveBlockInDatabase(block(false));
    expect(mockSaveStats).toHaveBeenCalledTimes(1);
  });

  test('a stale block writes no ordpool stats, its blocks row is still saved', async () => {
    await BlocksRepository.$saveBlockInDatabase(block(true));
    expect(mockSaveStats).not.toHaveBeenCalled();
    expect(mockQuery.mock.calls.some((c) => String((c as unknown[])[0]).includes('INSERT INTO blocks'))).toBe(true);
  });
});
