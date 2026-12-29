import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { nodeSources } from './node-sources';

/** A real regtest block with outputs of every type, created and spent. Its source is in the file. */
const { block, spends, created } = require('../../__tests__/api/test-data/core-block-every-script.json');

describe('a block from bitcoind', () => {
  let getBlock: jest.SpyInstance;
  beforeEach(() => { getBlock = jest.spyOn(bitcoinClient, 'getBlock').mockImplementation(async () => structuredClone(block)); });
  afterEach(() => jest.restoreAllMocks());
  const read = async (): Promise<Map<string, IEsploraApi.Transaction>> =>
    new Map((await nodeSources('bitcoind').readBlockTransactions(block.hash)).map((tx) => [tx.txid, tx]));

  it('is one call, and holds every transaction in its order', async () => {
    expect([...(await read()).keys()]).toEqual(block.tx.map((tx) => tx.txid));
    expect(getBlock.mock.calls).toEqual([[block.hash, 3]]);
  });

  it('names the scripts like the esplora server', async () => {
    const txs = await read();
    const spent = Object.fromEntries(Object.entries<string>(spends).map(([kind, txid]) => [kind, txs.get(txid)?.vin[0].prevout?.scriptpubkey_type]));
    expect(spent).toEqual({
      'anchor': 'anchor', 'empty': 'empty', 'script without a type': 'unknown', 'future witness version': 'unknown',
      'taproot key path': 'v1_p2tr', 'taproot script path': 'v1_p2tr', 'taproot with an annex': 'v1_p2tr',
      'multisig in p2sh': 'p2sh', 'multisig in p2wsh': 'v0_p2wsh', 'bare multisig': 'multisig',
    });
    const outputs = txs.get(created)?.vout.slice(10).map((out) => [out.scriptpubkey, out.scriptpubkey_type]);
    expect(outputs).toEqual([
      ['6a0568656c6c6f', 'op_return'], ['6aac', 'op_return'], [`2105${'11'.repeat(32)}ac`, 'p2pk'], ['0003aabbcc', 'unknown'], ['51ae', 'unknown'],
    ]);
  });

  /** SYNTHETIC: before segwit was active such an output was spent without a witness. No regtest block can hold one. */
  it('holds a p2wsh output that is spent without a witness', async () => {
    const early = structuredClone(block);
    delete early.tx.find((tx) => tx.txid === spends['multisig in p2wsh']).vin[0].txinwitness;
    getBlock.mockResolvedValue(early);
    // Like the esplora server: a field without a value is left out.
    expect((await read()).get(spends['multisig in p2wsh'])?.vin[0]).toEqual({
      txid: expect.stringMatching(/^[0-9a-f]{64}$/), vout: expect.any(Number), is_coinbase: false, scriptsig: '', scriptsig_asm: '', sequence: 4294967295,
      prevout: expect.objectContaining({ scriptpubkey_type: 'v0_p2wsh' }),
    });
  });
});
