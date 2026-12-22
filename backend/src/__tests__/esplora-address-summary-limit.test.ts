const mockSummary = jest.fn();
const mockAddress = jest.fn();
jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: {
    $getAddressTransactionSummary: (...a: unknown[]) => mockSummary(...a),
    $getAddress: (...a: unknown[]) => mockAddress(...a),
  },
  bitcoinCoreApi: {},
}));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));

import ElectrsApi, { ADDRESS_SUMMARY_MAX_LIMIT } from '../api/bitcoin/esplora-api';
import walletApi from '../api/services/wallets';

/**
 * `/address/:a/txs/summary` answers 25 rows on rbitcoin unless the caller
 * asks for more with `limit` (1 to 5000, `HISTORY_SUMMARY_MAX_LIMIT` in
 * rbitcoin-esplora's handlers.rs; electrs reads at most 5000 and ignores the
 * parameter). Every caller states how many rows it needs.
 */
// A synthetic P2WPKH address: its hash is sha256('ordpool e2e paging: an address without transactions'), first 20 bytes; no key exists for it.
const ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';

function api(): { a: ElectrsApi; paths: string[] } {
  const paths: string[] = [];
  const a = new ElectrsApi();
  (a as unknown as { failoverRouter: { $get: jest.Mock } }).failoverRouter = { $get: jest.fn(async (p: string) => { paths.push(p); return []; }) };
  return { a, paths };
}

describe('$getAddressTransactionSummary limit', () => {
  test('the limit goes on the query', async () => {
    const { a, paths } = api();
    await a.$getAddressTransactionSummary(ADDRESS, 25);
    await a.$getAddressTransactionSummary(ADDRESS, 300);
    await a.$getAddressTransactionSummary(ADDRESS, 5000);
    expect(paths).toEqual([
      `/address/${ADDRESS}/txs/summary?limit=25`,
      `/address/${ADDRESS}/txs/summary?limit=300`,
      `/address/${ADDRESS}/txs/summary?limit=5000`,
    ]);
  });

  test('the bounds are rbitcoin\'s, 1 to 5000', () => {
    expect(ADDRESS_SUMMARY_MAX_LIMIT).toBe(5000);
  });

  test.each([0, 5001, -1, 2.5, NaN])('limit %p is refused before any request', async (limit) => {
    const { a, paths } = api();
    await expect(a.$getAddressTransactionSummary(ADDRESS, limit)).rejects.toThrow(RangeError);
    expect(paths).toEqual([]);
  });

  test('the wallet sync reads the full summary', async () => {
    mockSummary.mockReset().mockResolvedValue([]);
    mockAddress.mockReset().mockResolvedValue({ chain_stats: {} });
    await walletApi.$syncWalletAddress({ name: 'w', addresses: {}, lastPoll: 0 } as any, { address: ADDRESS } as any);
    expect(mockSummary).toHaveBeenCalledWith(ADDRESS, 5000);
  });
});
