import { Common } from '../../api/common';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { TransactionFlags } from '../../mempool.interfaces';

/** Mainnet transactions with one input each (P2WSH, P2SH, Taproot with an inscription), as our electrs answers `/tx/<txid>`, captured 2026-12-25. */
const [P2WSH, , TAPROOT]: IEsploraApi.Transaction[] = require('./test-data/ordpool-transactions-one-input.json');

const vin = (witness: string[], scriptsig = '') => ({ ...TAPROOT.vin[0], prevout: null, scriptsig, witness }) as unknown as IEsploraApi.Vin;
const [SIGNATURE, SCRIPT, CONTROL] = TAPROOT.vin[0].witness;
const ANNEX = '50' + 'ab'.repeat(4);
const WITH_SIGHASH = SIGNATURE + '01';

// BIP 341: a control block has 33 + 32m bytes, 66 + 64m hex characters.
describe('inputIsMaybeInscription tells a Taproot script spend by its control block', () => {
  it.each([
    ['a control block of 33 bytes', [SIGNATURE, SCRIPT, CONTROL]],
    ['a control block of 65 bytes', [SIGNATURE, SCRIPT, CONTROL + 'cd'.repeat(32)]],
    ['a signature with a sighash byte', [WITH_SIGHASH, SCRIPT, CONTROL]],
    ['an annex', [SIGNATURE, SCRIPT, CONTROL, ANNEX]],
    ['a script without a signature', [SCRIPT, CONTROL]],
    ['a script without a signature, 65 bytes of control block', [SCRIPT, CONTROL + 'cd'.repeat(32)]],
  ])('%s: yes', (_, witness) => {
    expect(Common.inputIsMaybeInscription(vin(witness))).toBe(true);
  });

  it.each([
    ['a P2WSH spend of mainnet', P2WSH.vin[0].witness],
    ['a last item one byte longer than a control block', [SCRIPT, CONTROL + 'cd']],
    ['64 bytes first and no control block', [SIGNATURE, SCRIPT, CONTROL + 'cd']],
    ['65 bytes first and no control block', [WITH_SIGHASH, SCRIPT, CONTROL + 'cd']],
    ['two items, 65 bytes first', [WITH_SIGHASH, 'ab'.repeat(20)]],
  ])('%s: no', (_, witness) => {
    expect(Common.inputIsMaybeInscription(vin(witness))).toBe(false);
  });

  it('a scriptsig rules Taproot out', () => {
    expect(Common.inputIsMaybeInscription(vin([SCRIPT, CONTROL], '160014' + 'ab'.repeat(20)))).toBe(false);
  });

  it('a mainnet inscription has its flag without the prevout, too', async () => {
    const flags = async (tx: IEsploraApi.Transaction) => BigInt(await Common.getTransactionFlags({ ...tx, vsize: tx.weight / 4 } as any, 860000)) & TransactionFlags.inscription;
    expect(await flags(TAPROOT)).toBe(TransactionFlags.inscription);
    expect(await flags({ ...TAPROOT, vin: [vin([SIGNATURE, SCRIPT, CONTROL])] })).toBe(TransactionFlags.inscription);
  });
});
