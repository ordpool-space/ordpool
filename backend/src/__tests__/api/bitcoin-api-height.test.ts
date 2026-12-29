import { bitcoinCoreApi } from '../../api/bitcoin/bitcoin-api-factory';
import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import blocks from '../../api/blocks';

// No transaction waits in the mempool here: every answer is Core's.
jest.mock('../../api/mempool', () => ({ __esModule: true, default: { getMempool: () => ({}) } }));

/**
 * The height of a confirmed transaction belongs to its block, and Bitcoin Core
 * names that block. The backend hears of a new block later than Core has it, so
 * its own height says nothing about where a transaction is.
 */

/** A real regtest block. Its source is in the file. */
const { block } = require('./test-data/core-block-every-script.json');
const tx = block.tx[1];

/** Core's answers for `tx` with `confirmations` blocks on it. */
function coreAnswers(confirmations: number): void {
  jest.spyOn(bitcoinClient, 'getRawTransaction').mockImplementation(async () => structuredClone({ ...tx, blockhash: block.hash, blocktime: block.time, time: block.time, confirmations }));
  jest.spyOn(bitcoinClient, 'getBlockHeader').mockImplementation(async () => ({ hash: block.hash, height: block.height, confirmations, time: block.time }));
}

describe('a confirmed transaction from Bitcoin Core', () => {
  let backendHeight: jest.SpyInstance;
  beforeEach(() => { backendHeight = jest.spyOn(blocks, 'getCurrentBlockHeight'); });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['knows the same blocks as Core', 0],
    ['is one block behind Core', -1],
    ['is three blocks behind Core', -3],
    ['is one block ahead of Core', 1],
  ])('has the height of its block while the backend %s', async (_, lag) => {
    const confirmations = 5;
    backendHeight.mockReturnValue(block.height + confirmations - 1 + lag);
    coreAnswers(confirmations);
    const { status } = await bitcoinCoreApi.$getRawTransaction(tx.txid);
    expect(status).toEqual({ confirmed: true, block_height: block.height, block_hash: block.hash, block_time: block.time });
  });

  it('asks Core once for the height of a block', async () => {
    coreAnswers(5);
    const api = new (bitcoinCoreApi.constructor as new (client: unknown) => typeof bitcoinCoreApi)(bitcoinClient);
    await api.$getRawTransaction(tx.txid);
    await api.$getRawTransaction(tx.txid);
    expect((bitcoinClient.getBlockHeader as jest.Mock).mock.calls).toEqual([[block.hash, true]]);
  });

  it('asks Core for no height of the transactions whose outputs it spends', async () => {
    coreAnswers(5);
    // Spends an output of `tx`, in a block of its own.
    const spend = structuredClone(block.tx[2]);
    expect(spend.vin[0].txid).toBe(tx.txid);
    (bitcoinClient.getRawTransaction as jest.Mock).mockImplementation(async (txid: string) => txid === tx.txid
      ? { ...structuredClone(tx), confirmations: 5, blockhash: 'ab'.repeat(32), blocktime: block.time }
      : { ...spend, vin: spend.vin.map(({ prevout: _prevout, ...vin }) => vin), confirmations: 5, blockhash: block.hash, blocktime: block.time });
    const api = new (bitcoinCoreApi.constructor as new (client: unknown) => typeof bitcoinCoreApi)(bitcoinClient);
    const read = await api.$getRawTransaction(spend.txid, false, true);
    expect(read.vin[0].prevout?.scriptpubkey).toBe(tx.vout[spend.vin[0].vout].scriptPubKey.hex);
    expect((bitcoinClient.getBlockHeader as jest.Mock).mock.calls).toEqual([[block.hash, true]]);
  });

  it('that waits in the mempool has no height, and Core is asked for none', async () => {
    coreAnswers(5);
    (bitcoinClient.getRawTransaction as jest.Mock).mockImplementation(async () => structuredClone(tx));
    const { status } = await bitcoinCoreApi.$getRawTransaction(tx.txid, false, true);
    expect(status).toEqual({ confirmed: false });
    expect(bitcoinClient.getBlockHeader).not.toHaveBeenCalled();
  });

  it('the genesis coinbase, which Core does not hand out, is in block 0', async () => {
    coreAnswers(5);
    (bitcoinClient.getRawTransaction as jest.Mock).mockRejectedValue(new Error('The genesis block coinbase is not considered an ordinary transaction and cannot be retrieved'));
    const hash = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
    jest.spyOn(bitcoinClient, 'getBlockHash').mockResolvedValue(hash);
    jest.spyOn(bitcoinClient, 'getBlock').mockResolvedValue({ hash, height: 0, time: 1296688602, tx: [structuredClone(block.tx[0])] });
    (bitcoinClient.getBlockHeader as jest.Mock).mockResolvedValue({ hash, height: 0 });
    backendHeight.mockReturnValue(140);
    const { status } = await bitcoinCoreApi.$getRawTransaction(block.tx[0].txid);
    expect(status).toEqual({ confirmed: true, block_height: 0, block_hash: hash, block_time: 1296688602 });
  });
});
