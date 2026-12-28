import { Common } from '../../api/common';
import transactionUtils from '../../api/transaction-utils';
import { TransactionExtended } from '../../mempool.interfaces';
import { getVarIntLength, opcodes, parseMultisigScript } from '../../utils/bitcoin-script';

type Vin = TransactionExtended['vin'][number];
type Vout = TransactionExtended['vout'][number];

/** A script path spend at which upstream's rule ends with "standard": no control block, another leaf version than Tapscript or a stack item above 80 bytes. */
export function endsAtScriptPath({ prevout, witness }: Vin): boolean {
  if (prevout?.scriptpubkey_type !== 'v1_p2tr' || !(witness?.length > 1)) { return false; }
  const controlBlock = witness[witness.length - 1];
  return !controlBlock.length
    || (parseInt(controlBlock.slice(0, 2), 16) & 0xfe) !== 0xc0
    || witness.slice(0, -2).some((item) => item.length > 160);
}

const hasAnnex = ({ prevout, witness }: Vin): boolean =>
  prevout?.scriptpubkey_type === 'v1_p2tr' && witness?.length > 1 && witness[witness.length - 1].startsWith('50');

function isNonStandardInput(vin: Vin, height: number): boolean {
  if (vin.scriptsig.length / 2 > 1650 || (vin.scriptsig_asm ?? '').split(' ').some((op) => opcodes[op] > opcodes['OP_16'])) { return true; }
  switch (vin.prevout?.scriptpubkey_type) {
    case 'p2sh': return transactionUtils.countScriptSigops(vin.inner_redeemscript_asm) / 4 > 15;
    case 'unknown': case 'provably_unspendable': case 'empty': return true;
    case 'anchor': return Common.isNonStandardAnchor(vin, height);
    default: return hasAnnex(vin);
  }
}

function isNonStandardOutput({ scriptpubkey: script, scriptpubkey_type: type, scriptpubkey_asm: asm }: Vout): boolean {
  switch (type) {
    case 'nonstandard': case 'provably_unspendable': case 'empty': return true;
    case 'unknown': return script.startsWith('00') || !Common.isWitnessProgram(script);
    case 'multisig': {
      const limits = parseMultisigScript(asm);
      return !limits || limits.n < 1 || limits.n > 3 || limits.m < 1 || limits.m > limits.n;
    }
    default: return false;
  }
}

export function isDust({ scriptpubkey: script, scriptpubkey_type: type, value }: Vout): boolean {
  const size = script.length / 2;
  return type !== 'op_return' && value < (size + getVarIntLength(size) + 8 + (Common.isWitnessProgram(script) ? 67 : 148)) * 3;
}

/**
 * The rule upstream mempool computes "non-standard" with (Common.isNonStandard in
 * mempool/mempool), as rows of the database were computed with it. It differs
 * from the rule of this backend in what it does not look at, and a program that
 * explains a stored flag needs to know what it says.
 */
export function isNonStandardUpstream(tx: TransactionExtended, height: number): boolean {
  if (tx.version > 0 && Common.isNonStandardVersion(tx, height)) { return true; }
  if (tx.weight > 400_000 || Common.getNonWitnessSize(tx) < 65 || (tx.sigops ?? 0) > 16_000 || Common.isNonStandardLegacySigops(tx, height)) { return true; }
  for (const vin of tx.vin) {
    if (vin.is_coinbase) { return false; }
    if (isNonStandardInput(vin, height)) { return true; }
    if (endsAtScriptPath(vin)) { return false; }
  }
  for (const vout of tx.vout) {
    if (isNonStandardOutput(vout)) { return true; }
    // The first dust output decides, whatever follows it.
    if (isDust(vout)) { return !Common.isStandardEphemeralDust(tx, height); }
  }
  const data = tx.vout.filter((vout) => vout.scriptpubkey_type === 'op_return');
  return data.length > 0 && !Common.isStandardOpReturn(data.reduce((bytes, vout) => bytes + vout.scriptpubkey.length / 2, 0), data.length, height);
}
