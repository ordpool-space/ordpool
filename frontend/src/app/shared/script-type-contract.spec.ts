import { ESPLORA_SCRIPT_TYPE_CASES, scriptToAsm } from 'ordpool-parser';

import { Transaction } from '../interfaces/electrs.interface';
import { decodeRawTransaction, encodePsbt, getTransactionFlags, PsbtKeyValueMap } from './transaction.utils';

/**
 * A script has one type name on this website, whether its transaction comes from
 * our backend or was pasted into the preview, where the browser reads it alone:
 * the name rbitcoin gives. The flags read that name.
 *
 * The table is the one of ordpool-parser.
 * SYNTHETIC: the transactions around the scripts are made up.
 */
const HEIGHT = 900_000;
const TXID = 'aa'.repeat(32);
const SPENT = 'bb'.repeat(32);
const PLAIN = '0014' + '22'.repeat(20);
const cases = ESPLORA_SCRIPT_TYPE_CASES.map((c) => [c.name, c] as const);

/** One output on the wire. Every script of the table is shorter than 65,536 bytes. */
function wireOutput(script: string): string {
  const length = script.length / 2;
  return 'e803000000000000' + (length < 0xfd ? length.toString(16).padStart(2, '0') : 'fd' + (length & 0xff).toString(16).padStart(2, '0') + (length >> 8).toString(16).padStart(2, '0')) + script;
}
const rawTx = (script: string): string => `0200000001${SPENT}0000000000ffffffff01${wireOutput(script)}00000000`;
const bytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));

const output = (scriptpubkey: string, scriptpubkey_type: string, value: number) => ({ scriptpubkey, scriptpubkey_asm: scriptToAsm(scriptpubkey), scriptpubkey_type, value });
/** The transaction as our backend sends it. */
const sent = (vout: object, prevout: object): Transaction => ({
  txid: TXID, version: 2, locktime: 0, size: 100, weight: 400, fee: 1000,
  vin: [{ txid: SPENT, vout: 0, is_coinbase: false, scriptsig: '', scriptsig_asm: '', sequence: 0xffffffff, prevout }],
  vout: [vout],
  status: { confirmed: true, block_height: HEIGHT, block_hash: 'cc'.repeat(32), block_time: 1 },
} as unknown as Transaction);

describe('the type name of a script', () => {
  it.each(cases)('%s: is the one of rbitcoin in a pasted transaction', (_, c) => {
    const { vout } = decodeRawTransaction(rawTx(c.script), '').tx;
    expect(vout.map((out) => [out.scriptpubkey, out.scriptpubkey_type])).toEqual([[c.script, c.rbitcoin]]);
  });

  it.each(cases)('%s: is the one of rbitcoin in the spent output of a pasted PSBT', (_, c) => {
    const witnessUtxo: PsbtKeyValueMap = new Map([[0x01, [{ keyData: new Uint8Array(), value: bytes(wireOutput(c.script)) }]]]);
    const psbt = Array.from(encodePsbt(bytes(rawTx(PLAIN)), [witnessUtxo], [new Map()]), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const { prevout } = decodeRawTransaction(psbt, '').tx.vin[0];
    expect([prevout?.scriptpubkey, prevout?.scriptpubkey_type]).toEqual([c.script, c.rbitcoin]);
  });

  /** The file is shared with `script-type-contract.test.ts` of the backend, which computes the same flags with its own code. */
  it('gives every script the flags that the backend stores', async () => {
    const computed = {};
    for (const [name, c] of cases) {
      const created = sent(output(c.script, c.rbitcoin, 1000), output(PLAIN, 'v0_p2wpkh', 2000));
      const spent = sent(output(PLAIN, 'v0_p2wpkh', 1000), output(c.script, c.rbitcoin, 2000));
      computed[name] = { created: String(await getTransactionFlags(created, null, null, HEIGHT, '')), spent: String(await getTransactionFlags(spent, null, null, HEIGHT, '')) };
    }
    expect(computed).toEqual(require('../../../../backend/src/__tests__/api/test-data/script-type-flags.json').flags);
  });
});
