import { TransactionFlags } from './filters.utils';
import { getTransactionFlags } from './transaction.utils';

const isMarked = async (tx: any, height?: number): Promise<boolean> =>
  ((await getTransactionFlags(tx, undefined, undefined, height, '')) & TransactionFlags.nonstandard) !== 0n;

// synthetic: each case is one transaction at a limit and one just behind it
const P2PKH = '76a914' + '66'.repeat(20) + '88ac';
const P2SH = 'a914' + '55'.repeat(20) + '87';
const output = (scriptpubkey: string, scriptpubkey_type: string, value = 100_000): any => ({ scriptpubkey, scriptpubkey_asm: '', scriptpubkey_type, value });
const input = (parts: object = {}): any => ({
  txid: '11'.repeat(32), vout: 0, sequence: 4294967293, is_coinbase: false, scriptsig: '', scriptsig_asm: '', witness: [], prevout: output(P2PKH, 'p2pkh'), ...parts,
});
const transaction = (parts: object = {}): any => ({
  txid: '22'.repeat(32), version: 2, locktime: 0, size: 100, weight: 400, fee: 500, vin: [input()], vout: [output(P2PKH, 'p2pkh')], status: { confirmed: false }, ...parts,
});

describe('the limits of the non-standard mark (Bitcoin Core v30.2)', () => {
  it('synthetic: the frame of the cases below is standard', async () => {
    expect(await isMarked(transaction())).toBe(false);
  });

  it('synthetic: a weight of 400000 is standard, 400001 is not (IsStandardTx in src/policy/policy.cpp)', async () => {
    expect(await isMarked(transaction({ weight: 400_000 }))).toBe(false);
    expect(await isMarked(transaction({ weight: 400_001 }))).toBe(true);
  });

  it('synthetic: 65 bytes without the witness are standard, 64 are not (PreChecks in src/validation.cpp)', async () => {
    expect(await isMarked(transaction({ weight: 260 }))).toBe(false);
    expect(await isMarked(transaction({ weight: 256 }))).toBe(true);
  });

  it('synthetic: a sigops cost of 16000 is standard, 16001 is not (PreChecks in src/validation.cpp)', async () => {
    expect(await isMarked(transaction({ sigops: 16_000 }))).toBe(false);
    expect(await isMarked(transaction({ sigops: 16_001 }))).toBe(true);
  });

  it('synthetic: 2500 legacy sigops are standard, 2501 are not from block 921000 on (CheckSigopsBIP54 in src/policy/policy.cpp)', async () => {
    const spending = (keys: number): any => transaction({ weight: 390_000, vin: Array.from({ length: keys }, () => input({ prevout: { ...output(P2PKH, 'p2pkh'), scriptpubkey_asm: 'OP_DUP OP_HASH160 OP_PUSHBYTES_20 ' + '66'.repeat(20) + ' OP_EQUALVERIFY OP_CHECKSIG' } })) });
    expect(await isMarked(spending(2_500), 921_000)).toBe(false);
    expect(await isMarked(spending(2_501), 921_000)).toBe(true);
    expect(await isMarked(spending(2_501))).toBe(true);
    expect(await isMarked(spending(2_501), 920_999)).toBe(false);
  });

  it('synthetic: a scriptSig of 1650 bytes is standard, 1651 are not (IsStandardTx in src/policy/policy.cpp)', async () => {
    expect(await isMarked(transaction({ weight: 8_000, vin: [input({ scriptsig: '51'.repeat(1_650) })] }))).toBe(false);
    expect(await isMarked(transaction({ weight: 8_000, vin: [input({ scriptsig: '51'.repeat(1_651) })] }))).toBe(true);
  });

  it('synthetic: a scriptSig only pushes data, OP_RESERVED counts as a push (IsPushOnly in src/script/script.cpp)', async () => {
    expect(await isMarked(transaction({ vin: [input({ scriptsig: '60', scriptsig_asm: 'OP_PUSHNUM_16' })] }))).toBe(false);
    expect(await isMarked(transaction({ vin: [input({ scriptsig: '50', scriptsig_asm: 'OP_RESERVED' })] }))).toBe(false);
    expect(await isMarked(transaction({ vin: [input({ scriptsig: '6061', scriptsig_asm: 'OP_PUSHNUM_16 OP_NOP' })] }))).toBe(true);
    // the script counts, not the text of the server
    expect(await isMarked(transaction({ vin: [input({ scriptsig: '6061' })] }))).toBe(true);
  });

  it('synthetic: 15 sigops in a redeem script are standard, 16 are not (AreInputsStandard in src/policy/policy.cpp)', async () => {
    const redeeming = (sigops: number): any => transaction({ vin: [input({ prevout: output(P2SH, 'p2sh'), scriptsig: sigops.toString(16).padStart(2, '0') + 'ac'.repeat(sigops), scriptsig_asm: `OP_PUSHBYTES_${sigops} ${'ac'.repeat(sigops)}`, inner_redeemscript_asm: Array(sigops).fill('OP_CHECKSIG').join(' ') })] });
    expect(await isMarked(redeeming(15))).toBe(false);
    expect(await isMarked(redeeming(16))).toBe(true);
  });

  it('synthetic: version 3 is standard after block 863500', async () => {
    expect(await isMarked(transaction({ version: 3 }), 863_500)).toBe(true);
    expect(await isMarked(transaction({ version: 3 }), 863_501)).toBe(false);
    expect(await isMarked(transaction({ version: 2 }), 863_500)).toBe(false);
  });

  it('synthetic: spending a script without a type is non-standard, whatever the server calls it (AreInputsStandard in src/policy/policy.cpp)', async () => {
    for (const type of ['unknown', 'nonstandard', 'p2pkh']) {
      expect(await isMarked(transaction({ vin: [input({ prevout: output('51', type) })] }))).toBe(true);
    }
  });

  it.each([
    ['P2PKH', P2PKH, 'p2pkh', 546],
    ['P2SH', P2SH, 'p2sh', 540],
    ['P2WPKH', '0014' + '22'.repeat(20), 'v0_p2wpkh', 294],
    ['P2WSH', '0020' + '44'.repeat(32), 'v0_p2wsh', 330],
    ['P2TR', '5120' + '77'.repeat(32), 'v1_p2tr', 330],
  ])('synthetic: %s with the dust limit is standard, one sat less is not (GetDustThreshold in src/policy/policy.cpp)', async (_name, script, type, limit) => {
    expect(await isMarked(transaction({ vout: [output(script, type, limit)] }))).toBe(false);
    expect(await isMarked(transaction({ vout: [output(script, type, limit - 1)] }))).toBe(true);
  });

  it('synthetic: an OP_RETURN of 83 bytes is standard before block 921000, 84 are not (IsStandardTx in src/policy/policy.cpp)', async () => {
    const carrying = (bytes: number): any => transaction({ vout: [output('6a4c' + (bytes - 3).toString(16) + '01'.repeat(bytes - 3), 'op_return', 0)] });
    expect(await isMarked(carrying(83), 920_999)).toBe(false);
    expect(await isMarked(carrying(84), 920_999)).toBe(true);
    expect(await isMarked(carrying(84), 921_000)).toBe(false);
  });
});
