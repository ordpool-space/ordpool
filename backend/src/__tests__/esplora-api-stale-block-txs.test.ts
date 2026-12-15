const mockCoreGetBlock = jest.fn();
const mockCoreGetTxsForBlock = jest.fn();
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: {},
  bitcoinCoreApi: {
    $getBlock: (...a: unknown[]) => mockCoreGetBlock(...a),
    $getTxsForBlock: (...a: unknown[]) => mockCoreGetTxsForBlock(...a),
  },
}));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));

import ElectrsApi from '../api/bitcoin/esplora-api';

// electrs's /internal/block/<hash>/txs for a block outside its best chain:
// every entry `status: { confirmed: false }` (observed on api.ordpool.space
// for stale block 971345), and in lightmode some entries missing.
const STALE_HASH = '0000000000000000000142719d3f352f5680b80874d73c380a88e9762cda3ee5';
const tx = (n: number, confirmed: boolean) => ({ txid: n.toString(16).padStart(64, '0'), status: confirmed ? { confirmed: true, block_height: 1, block_hash: 'h', block_time: 1 } : { confirmed: false } });
const coreTxs = [tx(1, true), tx(2, true), tx(3, true)];

function api(electrsAnswer: unknown): ElectrsApi {
  const a = new ElectrsApi();
  (a as unknown as { failoverRouter: { $get: jest.Mock } }).failoverRouter = { $get: jest.fn(async () => electrsAnswer) };
  return a;
}

describe('$getTxsForBlock for a block outside the best chain', () => {
  beforeEach(() => {
    mockCoreGetBlock.mockReset();
    mockCoreGetTxsForBlock.mockReset().mockResolvedValue(coreTxs);
  });

  test('an electrs answer short of the header count is replaced by the block from Core', async () => {
    mockCoreGetBlock.mockResolvedValue({ id: STALE_HASH, stale: true, tx_count: 3 });
    const txs = await api([tx(1, false), tx(3, false)]).$getTxsForBlock(STALE_HASH, true);
    expect(txs).toBe(coreTxs);
    expect(mockCoreGetBlock).toHaveBeenCalledWith(STALE_HASH);
    expect(mockCoreGetTxsForBlock).toHaveBeenCalledWith(STALE_HASH);
  });

  test('a complete electrs answer for a stale block is kept', async () => {
    mockCoreGetBlock.mockResolvedValue({ id: STALE_HASH, stale: true, tx_count: 2 });
    const answer = [tx(1, false), tx(2, false)];
    expect(await api(answer).$getTxsForBlock(STALE_HASH, true)).toBe(answer);
    expect(mockCoreGetTxsForBlock).not.toHaveBeenCalled();
  });

  test('a best-chain block costs no extra Core call', async () => {
    const answer = [tx(1, true), tx(2, true)];
    expect(await api(answer).$getTxsForBlock(STALE_HASH, true)).toBe(answer);
    expect(mockCoreGetBlock).not.toHaveBeenCalled();
    expect(mockCoreGetTxsForBlock).not.toHaveBeenCalled();
  });

  test('without fallbackToCore the electrs answer stands', async () => {
    const answer = [tx(1, false)];
    expect(await api(answer).$getTxsForBlock(STALE_HASH, false)).toBe(answer);
    expect(mockCoreGetBlock).not.toHaveBeenCalled();
  });

  test('a block Core does not call stale keeps the electrs answer', async () => {
    mockCoreGetBlock.mockResolvedValue({ id: STALE_HASH, stale: false, tx_count: 3 });
    const answer = [tx(1, false)];
    expect(await api(answer).$getTxsForBlock(STALE_HASH, true)).toBe(answer);
    expect(mockCoreGetTxsForBlock).not.toHaveBeenCalled();
  });
});
