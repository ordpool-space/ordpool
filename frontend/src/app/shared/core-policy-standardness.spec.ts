import { TransactionFlags } from './filters.utils';
import { getTransactionFlags } from './transaction.utils';

/** Real transactions, source and month are in the file. */
const real = require('./test-data/core-policy-transactions.json');

const isMarked = async (tx: any, height?: number): Promise<boolean> =>
  ((await getTransactionFlags(tx, undefined, undefined, height, '')) & TransactionFlags.nonstandard) !== 0n;

/** A copy of a transaction with some parts changed: everything built with it is synthetic. */
const changed = (tx: any, parts: object): any => ({ ...tx, ...parts });

describe('the non-standard mark follows Bitcoin Core v30.2', () => {
  describe('dust outputs (IsStandardTx in src/policy/policy.cpp, PreCheckEphemeralTx in src/policy/ephemeral_policy.cpp)', () => {
    const { twoDustOutputs, oneDustOutputNoFee } = real;

    it('one dust output without a fee is standard', async () => {
      expect(oneDustOutputNoFee.fee).toBe(0);
      expect(await isMarked(oneDustOutputNoFee, oneDustOutputNoFee.status.block_height)).toBe(false);
      expect(await isMarked(oneDustOutputNoFee)).toBe(false);
    });

    it('two dust outputs without a fee are non-standard', async () => {
      expect(twoDustOutputs.fee).toBe(0);
      expect(await isMarked(twoDustOutputs, twoDustOutputs.status.block_height)).toBe(true);
      // the same transaction unconfirmed and in a block of today: only the number of dust outputs decides
      expect(await isMarked(twoDustOutputs, 953_243)).toBe(true);
      expect(await isMarked(twoDustOutputs)).toBe(true);
    });

    it('synthetic: one dust output with a fee is non-standard', async () => {
      expect(await isMarked(changed(oneDustOutputNoFee, { fee: 1 }), 953_243)).toBe(true);
    });

    it('synthetic: one dust output without a fee is non-standard before block 905000', async () => {
      expect(await isMarked(oneDustOutputNoFee, 904_999)).toBe(true);
      expect(await isMarked(oneDustOutputNoFee, 905_000)).toBe(false);
    });

    it('synthetic: an output after the dust output is judged as well', async () => {
      const odd = { scriptpubkey: '51', scriptpubkey_asm: 'OP_PUSHNUM_1', scriptpubkey_type: 'unknown', value: 100_000 };
      expect(await isMarked(changed(oneDustOutputNoFee, { vout: [...oneDustOutputNoFee.vout, odd] }), 953_243)).toBe(true);
      expect(await isMarked(changed(oneDustOutputNoFee, { vout: [...oneDustOutputNoFee.vout, { ...oneDustOutputNoFee.vout[0], value: 100_000 }] }), 953_243)).toBe(false);
    });
  });

  describe('the version (IsStandardTx in src/policy/policy.cpp)', () => {
    it.each([[0, true], [1, false], [2, false], [3, false], [4, true], [-1, true], [0xffffffff, true]])('synthetic: version %s, marked: %s', async (version, marked) => {
      expect(await isMarked(changed(real.oneDustOutputNoFee, { version }), 953_243)).toBe(marked);
    });
  });

  describe('a coinbase (PreChecks in src/validation.cpp)', () => {
    const coinbase = real.coinbaseRolledVersion;

    it('is never marked, whatever its version is', async () => {
      expect(coinbase.version).toBe(695945084);
      expect(await isMarked(coinbase, coinbase.status.block_height)).toBe(false);
      expect(await isMarked(coinbase)).toBe(false);
    });

    it('synthetic: is never marked, whatever its size and its number of signature operations are', async () => {
      expect(await isMarked(changed(coinbase, { version: 2, weight: 400_001 }), 962_293)).toBe(false);
      expect(await isMarked(changed(coinbase, { version: 2, sigops: 16_001 }), 962_293)).toBe(false);
    });
  });

  // synthetic from here on: one input or one output that no transaction in our sample carries, inside a standard transaction
  const output = (scriptpubkey: string, scriptpubkey_type: string, value = 100_000): any => ({ scriptpubkey, scriptpubkey_asm: '', scriptpubkey_type, value });
  const spend = (scriptpubkey: string, scriptpubkey_type: string, witness?: string[], scriptsig = ''): any => ({
    txid: '11'.repeat(32), vout: 0, sequence: 4294967293, is_coinbase: false, scriptsig, scriptsig_asm: '', witness, prevout: output(scriptpubkey, scriptpubkey_type),
  });
  const P2WPKH = '0014' + '22'.repeat(20);
  // 100 bytes without the witness; the bytes of the witness items are enough, the rule only takes them off again
  const weight = (vin: any): number => 400 + (vin.witness ?? []).join('').length / 2 + 3 * (vin.witness ?? []).length + 5;
  const frame = (vin: any, vout: any): any => changed(real.opSuccess, { fee: 500, weight: weight(vin), vin: [vin], vout: [vout] });
  const withInput = (vin: any): any => frame(vin, output(P2WPKH, 'v0_p2wpkh'));
  const withOutput = (vout: any): any => frame(spend(P2WPKH, 'v0_p2wpkh', ['30'.repeat(71), '02' + '33'.repeat(32)]), vout);

  it('synthetic: the frame of the cases below is standard', async () => {
    expect(await isMarked(withInput(spend(P2WPKH, 'v0_p2wpkh', ['30'.repeat(71), '02' + '33'.repeat(32)])))).toBe(false);
    expect(await isMarked(withOutput(output(P2WPKH, 'v0_p2wpkh')))).toBe(false);
  });

  describe('OP_SUCCESS in a tapscript (SCRIPT_VERIFY_DISCOURAGE_OP_SUCCESS, ExecuteWitnessScript in src/script/interpreter.cpp)', () => {
    const { opSuccess } = real;
    const withScript = (script: string): any => changed(opSuccess, { vin: [{ ...opSuccess.vin[0], witness: [script, opSuccess.vin[0].witness[1]] }] });

    it('is non-standard', async () => {
      expect(opSuccess.vin[0].witness[0]).toBe('50');
      expect(await isMarked(opSuccess, opSuccess.status.block_height)).toBe(true);
      expect(await isMarked(opSuccess)).toBe(true);
    });

    it('synthetic: the same byte inside a push is data', async () => {
      expect(await isMarked(withScript('51'), 758_737)).toBe(false);
      expect(await isMarked(withScript('0150'), 758_737)).toBe(false);
      expect(await isMarked(withScript('015050'), 758_737)).toBe(true);
    });
  });

  describe('the witness of P2WSH (IsWitnessStandard in src/policy/policy.cpp)', () => {
    const P2WSH = '0020' + '44'.repeat(32);
    const cases: [string, string[], boolean][] = [
      ['a script of 3600 bytes', ['51'.repeat(3600)], false],
      ['a script of 3601 bytes', ['51'.repeat(3601)], true],
      ['100 items', [...Array(100).fill('01'), '51'], false],
      ['101 items', [...Array(101).fill('01'), '51'], true],
      ['an item of 80 bytes', ['01'.repeat(80), '51'], false],
      ['an item of 81 bytes', ['01'.repeat(81), '51'], true],
    ];

    it.each(cases)('synthetic: %s', async (_name, witness, marked) => {
      expect(await isMarked(withInput(spend(P2WSH, 'v0_p2wsh', witness)))).toBe(marked);
      // the limits are older than SegWit itself, so they hold from its first block on
      expect(await isMarked(withInput(spend(P2WSH, 'v0_p2wsh', witness)), 481_824)).toBe(marked);
      // the same script inside P2SH
      expect(await isMarked(withInput(spend('a914' + '55'.repeat(20) + '87', 'p2sh', witness, '22' + P2WSH)))).toBe(marked);
    });
  });

  describe('witness programs', () => {
    it('synthetic: a witness on an anchor input is non-standard (IsWitnessStandard in src/policy/policy.cpp)', async () => {
      expect(await isMarked(withInput(spend('51024e73', 'anchor', [])))).toBe(false);
      expect(await isMarked(withInput(spend('51024e73', 'anchor')))).toBe(false);
      expect(await isMarked(withInput(spend('51024e73', 'anchor', ['01'])))).toBe(true);
    });

    it('synthetic: a witness without a witness program is non-standard (IsWitnessStandard in src/policy/policy.cpp)', async () => {
      const P2PKH = '76a914' + '66'.repeat(20) + '88ac';
      expect(await isMarked(withInput(spend(P2PKH, 'p2pkh')))).toBe(false);
      expect(await isMarked(withInput(spend(P2PKH, 'p2pkh', ['01'])))).toBe(true);
    });

    it('synthetic: only version 0 is standard inside P2SH (VerifyWitnessProgram in src/script/interpreter.cpp)', async () => {
      const inP2sh = (redeemScript: string, type = 'p2sh'): any => withInput(spend('a914' + '55'.repeat(20) + '87', type, undefined, (redeemScript.length / 2).toString(16).padStart(2, '0') + redeemScript));
      expect(await isMarked(inP2sh(P2WPKH))).toBe(false);
      for (const redeemScript of ['5120' + '77'.repeat(32), '5114' + '77'.repeat(20), '51024e73', '6002' + '7777']) {
        expect(await isMarked(inP2sh(redeemScript))).toBe(true);
        // the script counts, not the type name of the server
        expect(await isMarked(inP2sh(redeemScript, 'unknown'))).toBe(true);
      }
    });

    // two scripts of version 16, outputs of transactions 8161a869…a135 (block 941926) and f8fe58e7…23b7 (block 977526)
    it.each(['6015004f31cfdaebbddd8fe4d26ba1f2f75d4236b22dae', '5c1523f7d602008080800494d437ad050000c80100daaf'])('synthetic: %s is a standard output and a non-standard input, whatever the server calls it', async (script) => {
      for (const type of ['unknown', 'multisig']) {
        expect(await isMarked(withOutput(output(script, type)))).toBe(false);
        expect(await isMarked(withInput(spend(script, type)))).toBe(true);
      }
    });
  });

  describe('the output types (Solver in src/script/solver.cpp, IsStandard in src/policy/policy.cpp)', () => {
    const key = (prefix: string, bytes: number): string => (bytes + 1).toString(16) + prefix + '88'.repeat(bytes);

    it('a multisig without valid keys is non-standard', async () => {
      const { multisigWithoutValidKeys } = real;
      expect(await isMarked(multisigWithoutValidKeys, multisigWithoutValidKeys.status.block_height)).toBe(true);
      for (const type of ['unknown', 'multisig']) {
        expect(await isMarked(withOutput(output(multisigWithoutValidKeys.vout[0].scriptpubkey, type)))).toBe(true);
      }
    });

    it.each(['longOpReturn', 'twoOpReturns'])('%s is non-standard before block 921000 and standard from there on', async (name) => {
      expect(await isMarked(real[name], real[name].status.block_height)).toBe(true);
      expect(await isMarked(real[name], 920_999)).toBe(true);
      expect(await isMarked(real[name], 921_000)).toBe(false);
      // the script counts, not the type name of the server
      const renamed = changed(real[name], { vout: real[name].vout.map((vout: any) => ({ ...vout, scriptpubkey_type: 'unknown' })) });
      expect(await isMarked(renamed, 920_999)).toBe(true);
      expect(await isMarked(renamed, 921_000)).toBe(false);
    });

    it.each([
      ['P2PK, 33 bytes, 02', key('02', 32) + 'ac', 'p2pk', false],
      ['P2PK, 33 bytes, 05', key('05', 32) + 'ac', 'p2pk', true],
      ['P2PK, 65 bytes, 04', key('04', 64) + 'ac', 'p2pk', false],
      ['P2PK, 65 bytes, 07', key('07', 64) + 'ac', 'p2pk', false],
      ['P2PK, 65 bytes, 02', key('02', 64) + 'ac', 'p2pk', true],
      ['1 of 1 with a hybrid key', '51' + key('06', 64) + '51ae', 'multisig', false],
      ['1 of 3', '51' + key('02', 32).repeat(3) + '53ae', 'multisig', false],
      ['1 of 4', '51' + key('02', 32).repeat(4) + '54ae', 'multisig', true],
      ['OP_RETURN with a push', '6a0401020304', 'op_return', false],
      ['OP_RETURN alone', '6a', 'op_return', false],
      ['OP_RETURN with another opcode', '6a61', 'op_return', true],
      ['OP_RETURN with a push that runs past the end', '6a0401', 'op_return', true],
      ['an empty script', '', 'empty', true],
    ])('synthetic: %s', async (_name, script, type, marked) => {
      expect(await isMarked(withOutput(output(script, type)))).toBe(marked);
    });
  });
});
