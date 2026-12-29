jest.mock('../../config', () => {
  const real = jest.requireActual('../../config').default;
  return { __esModule: true, default: { ...real, MEMPOOL: { ...real.MEMPOOL, BACKEND: 'esplora' } } };
});
jest.mock('../../api/mempool', () => ({ __esModule: true, default: { getMempool: () => ({}) } }));
jest.mock('../../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: { getRawTransaction: jest.fn(), getBlockHeader: jest.fn() } }));

import config from '../../config';
import bitcoinApi from '../../api/bitcoin/bitcoin-api-factory';
import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import { Common } from '../../api/common';
import transactionUtils from '../../api/transaction-utils';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';

/** Mainnet transactions with one input each (P2WSH, P2SH, Taproot), as our electrs answers `/tx/<txid>`, captured 2026-12-25. */
const TXS: IEsploraApi.Transaction[] = require('./test-data/ordpool-transactions-one-input.json');

const CORE_TYPE = { p2pkh: 'pubkeyhash', p2sh: 'scripthash', v0_p2wpkh: 'witness_v0_keyhash', v0_p2wsh: 'witness_v0_scripthash', v1_p2tr: 'witness_v1_taproot', op_return: 'nulldata' };
const coreVout = (o: IEsploraApi.Vout, n: number) =>
  ({ value: o.value / 1e8, n, scriptPubKey: { asm: 'x', hex: o.scriptpubkey, address: o.scriptpubkey_address, type: CORE_TYPE[o.scriptpubkey_type] } });

/** Core's `getrawtransaction <txid> true`: no prevout and no fee for a confirmed transaction. */
function core(txid: string): unknown {
  const tx = TXS.find((t) => t.txid === txid);
  if (tx) {
    return {
      txid, version: tx.version, locktime: tx.locktime, size: tx.size, weight: tx.weight, confirmations: 1, blockhash: tx.status.block_hash, blocktime: tx.status.block_time,
      vin: tx.vin.map((v) => ({ txid: v.txid, vout: v.vout, sequence: v.sequence, scriptSig: { asm: '', hex: v.scriptsig }, ...(v.witness?.length ? { txinwitness: v.witness } : {}) })),
      vout: tx.vout.map(coreVout),
    };
  }
  const spent = TXS.flatMap((t) => t.vin).filter((v) => v.txid === txid);
  const vout: unknown[] = [];
  spent.forEach((v) => vout[v.vout] = coreVout(v.prevout as IEsploraApi.Vout, v.vout));
  return { txid, version: 2, locktime: 0, size: 100, weight: 400, confirmations: 2, vin: [{ txid: '00'.repeat(32), vout: 0, sequence: 0 }], vout: Array.from(vout, (o) => o ?? coreVout(spent[0].prevout as IEsploraApi.Vout, 0)) };
}

describe('a transaction electrs does not answer is complete when it comes from Core', () => {
  beforeEach(() => {
    (bitcoinClient.getRawTransaction as unknown as jest.Mock).mockReset().mockImplementation(async (txid: string) => core(txid));
    (bitcoinClient.getBlockHeader as unknown as jest.Mock).mockReset().mockImplementation(async (hash: string) => ({ hash, height: TXS.find((t) => t.status.block_hash === hash)?.status.block_height }));
    config.MEMPOOL.BACKEND = 'esplora';
  });
  afterEach(() => jest.restoreAllMocks());

  const fromElectrs = async (tx: IEsploraApi.Transaction, addMempoolData: boolean) => {
    jest.spyOn(bitcoinApi, '$getRawTransaction').mockResolvedValueOnce(JSON.parse(JSON.stringify(tx)));
    return transactionUtils.$getTransactionExtendedRetry(tx.txid, false, false, false, addMempoolData);
  };
  const fromCore = async (tx: IEsploraApi.Transaction, addMempoolData: boolean) => {
    jest.spyOn(bitcoinApi, '$getRawTransaction').mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }));
    return transactionUtils.$getTransactionExtendedRetry(tx.txid, false, false, false, addMempoolData);
  };

  for (const tx of TXS) {
    const kind = tx.vin[0].prevout?.scriptpubkey_type;

    it(`${kind}: the prevouts, the fee and the rate are those of electrs`, async () => {
      const [electrs, retried] = [await fromElectrs(tx, false), await fromCore(tx, false)];
      expect(electrs.fee).toBeGreaterThan(0);
      expect(retried.vin.map((v) => v.prevout)).toEqual(electrs.vin.map((v) => v.prevout));
      expect(retried.fee).toBe(electrs.fee);
      expect(retried.status).toEqual(electrs.status);
      expect(retried.feePerVsize).toBe(electrs.feePerVsize);
      expect(retried.vin[0].inner_witnessscript_asm || '').toBe(electrs.vin[0].inner_witnessscript_asm || '');
      expect(retried.vin[0].inner_redeemscript_asm || '').toBe(electrs.vin[0].inner_redeemscript_asm || '');
    });

    it(`${kind}: the sigops and the adjusted size are those of electrs`, async () => {
      const [electrs, retried] = [await fromElectrs(tx, true), await fromCore(tx, true)] as any[];
      expect(retried.sigops).toBe(tx['sigops']);
      expect(retried.adjustedVsize).toBe(electrs.adjustedVsize);
      expect(retried.effectiveFeePerVsize).toBe(electrs.effectiveFeePerVsize);
    });

    it(`${kind}: the flags are those of electrs`, async () => {
      const [electrs, retried] = [await fromElectrs(tx, false), await fromCore(tx, false)];
      expect(await Common.getTransactionFlags(retried, 860000)).toBe(await Common.getTransactionFlags(electrs, 860000));
    });
  }

  it('without electrs as the backend the caller decides on the prevouts', async () => {
    config.MEMPOOL.BACKEND = 'none';
    expect((await fromCore(TXS[0], false)).vin[0].prevout).toBeNull();
  });
});
