import { getRedeemScript, hasOpSuccess, isWitnessStandard, solveScript } from 'ordpool-parser';

import { Common } from '../../api/common';
import { TransactionExtended, TransactionFlags } from '../../mempool.interfaces';
import { endsAtScriptPath, isDust, isNonStandardUpstream } from './upstream-standardness';

/** The flags of mempool that follow from a transaction, the outputs it spends and its height alone (`Common.setStaticFlags`). */
export const STATIC_FLAGS = [
  'rbf', 'no_rbf', 'v1', 'v2', 'v3', 'nonstandard',
  'p2pk', 'p2ms', 'p2pkh', 'p2sh', 'p2wpkh', 'p2wsh', 'p2tr', 'post_quantum',
  'op_return', 'fake_pubkey', 'inscription', 'fake_scripthash', 'annex',
  'coinjoin', 'consolidation', 'batch_payout',
  'sighash_all', 'sighash_none', 'sighash_single', 'sighash_default', 'sighash_acp',
] as const;
export type StaticFlag = typeof STATIC_FLAGS[number];

/** A flag whose stored value is not the one the backend computes. `stored`: it is set, but should not be. Without a reason it is unexplained. */
export interface Deviation { flag: StaticFlag; stored: boolean; reason: string | null }

type Vin = TransactionExtended['vin'][number];

const ANCHOR_SCRIPT = '51024e73';
/** At this height upstream's rule says what it says when no activation height applies: version 3 and anchors pass, while dust, large OP_RETURNs and legacy sigops are judged as before their activation. */
const WITHOUT_ACTIVATION = Common.V3_STANDARDNESS_ACTIVATION_HEIGHT.mainnet + 1;

const typeOf = (script: string | undefined): string => solveScript(script ?? '').type;
/** A server that looks only at the last byte, OP_CHECKMULTISIG or OP_CHECKMULTISIGVERIFY, calls such a script multisig. */
const looksLikeMultisig = (script: string): boolean => ['nonstandard', 'witness_unknown'].includes(typeOf(script)) && /a[ef]$/.test(script);

/**
 * A multisig that electrs calls unknown (is_bare_multisig in its src/rest.rs):
 * the number of keys in front of OP_CHECKMULTISIG has to be one of OP_1 to
 * OP_15. Bitcoin Core reads up to 20 keys, and pushes a number above 16 as a byte.
 */
const isMultisigElectrsMisses = (script: string): boolean => typeOf(script) === 'multisig' && !/5[1-9a-f]ae$/.test(script);

/** The transaction as a server describes it that gives these scripts another type name. */
function renamed(tx: TransactionExtended, applies: (script: string) => boolean, name: string): TransactionExtended {
  const rename = <T extends { scriptpubkey: string; scriptpubkey_type: string }>(out: T): T => applies(out.scriptpubkey) ? { ...out, scriptpubkey_type: name } : out;
  return { ...tx, vin: tx.vin.map((vin) => ({ ...vin, prevout: vin.prevout && rename(vin.prevout) })), vout: tx.vout.map(rename) };
}

/** The coinjoin heuristic without the conditions on tokens and on the ratio of inputs to outputs. */
function wasCoinjoin(tx: TransactionExtended): boolean {
  const spends: Record<string, number> = {};
  const pays: Record<string, number> = {};
  for (const { prevout } of tx.vin) { if (prevout?.scriptpubkey_address) { spends[prevout.scriptpubkey_address] = (spends[prevout.scriptpubkey_address] ?? 0) + 1; } }
  for (const { scriptpubkey_address: address } of tx.vout) { if (address) { pays[address] = (pays[address] ?? 0) + 1; } }
  const reused = Object.keys(pays).some((address) => pays[address] + (spends[address] ?? 0) > 1);
  // Every output of 0 sats counts as an amount of its own.
  const amounts = (values: (number | undefined)[]): number => new Set(values.filter((value) => value)).size + values.filter((value) => !value).length;
  return !reused && tx.vin.length >= 5 && tx.vout.length >= 5
    && amounts(tx.vin.map((vin) => vin.prevout?.value)) + amounts(tx.vout.map((vout) => vout.value)) <= (tx.vin.length + tx.vout.length) / 2;
}

/** What the rule of this backend looks at in an input and upstream's does not. */
function whyInput({ prevout, scriptsig, witness }: Vin): string | null {
  if (!prevout) { return null; }
  const type = typeOf(prevout.scriptpubkey);
  const redeemScript = type === 'scripthash' ? getRedeemScript(scriptsig) : null;
  if (redeemScript !== null && ['witness_unknown', 'witness_v1_taproot', 'anchor'].includes(typeOf(redeemScript))) { return 'future witness version in p2sh'; }
  if (witness?.length && !isWitnessStandard(prevout.scriptpubkey, scriptsig, witness)) { return 'witness limits'; }
  return type === 'witness_v1_taproot' && witness?.length > 1 && hasOpSuccess(witness[witness.length - 2]) ? 'op_success' : null;
}

/** What the rule of this backend looks at in the outputs and upstream's does not. */
function whyOutputs({ vout }: TransactionExtended): string | null {
  const dust = vout.filter(isDust).length;
  if (dust > 1) { return 'more than one dust output'; }
  // Upstream's rule ends at the dust output: it sees neither a type nor the size of the OP_RETURNs behind it.
  if (dust === 1) { return 'outputs beside a dust output'; }
  return vout.some((out) => typeOf(out.scriptpubkey) === 'nonstandard') ? 'output without a type' : null;
}

/** The first thing the rule of this backend looks at and upstream's does not. */
function whyStricter(tx: TransactionExtended): string | null {
  if (tx.version < 1) { return 'version below 1'; }
  if (tx.vin.some(endsAtScriptPath)) { return 'taproot script path'; }
  return tx.vin.map(whyInput).find((why) => why !== null) ?? whyOutputs(tx);
}

/**
 * Why upstream's rule marks a transaction and the rule of this backend does not.
 * There is one case: a bare multisig with a key Bitcoin Core accepts and
 * upstream does not read, because it is a hybrid key (06, 07) or is not pushed
 * with OP_PUSHBYTES. The mark has this reason only when it is gone once the
 * multisigs count as ordinary outputs.
 */
function whyWider(tx: TransactionExtended, height: number): string | null {
  const isMultisig = (out: TransactionExtended['vout'][number]): boolean => out.scriptpubkey_type === 'multisig' && typeOf(out.scriptpubkey) === 'multisig';
  const read = { ...tx, vout: tx.vout.map((out) => isMultisig(out) ? { ...out, scriptpubkey_type: 'p2pk' } : out) };
  return isNonStandardUpstream(read, height) ? null : 'multisig key upstream does not read';
}

/**
 * Why the mark "non-standard" is stored the way the rule of this backend does
 * not see it. Each reason is a computation with upstream's rule that gives the
 * stored value: as it is, with the types another server gives the scripts,
 * without the activation heights, or without the sigops.
 */
function whyNonStandard(given: TransactionExtended, height: number, stored: boolean): string | null {
  const isAnchor = (script: string): boolean => script === ANCHOR_SCRIPT;
  const tx = renamed(given, isAnchor, 'anchor');
  if (isNonStandardUpstream(tx, height) === stored) {
    if (!stored) { return whyStricter(tx); }
    return tx.vin[0].is_coinbase ? 'coinbase' : whyWider(tx, height);
  }
  if (isNonStandardUpstream(renamed(tx, isAnchor, 'unknown'), height) === stored) { return 'anchor called unknown'; }
  if (isNonStandardUpstream(renamed(tx, looksLikeMultisig, 'multisig'), height) === stored) { return 'unknown script called multisig'; }
  if (isNonStandardUpstream(renamed(tx, isMultisigElectrsMisses, 'unknown'), height) === stored) { return 'multisig called unknown'; }
  if (isNonStandardUpstream(tx, WITHOUT_ACTIVATION) === stored) { return 'no activation height'; }
  return isNonStandardUpstream({ ...tx, sigops: 0 }, height) === stored ? 'sigops not counted' : null;
}

function reasonOf(flag: StaticFlag, stored: boolean, tx: TransactionExtended, height: number): string | null {
  const gives = (other: TransactionExtended): boolean => ((Common.setStaticFlags(other, 0n, height) & TransactionFlags[flag]) !== 0n) === stored;
  switch (flag) {
    case 'nonstandard': return whyNonStandard(tx, height, stored);
    case 'p2ms':
    case 'fake_pubkey':
      if (gives(renamed(tx, looksLikeMultisig, 'multisig'))) { return 'unknown script called multisig'; }
      return gives(renamed(tx, (script) => typeOf(script) === 'multisig', 'unknown')) ? 'multisig called unknown' : null;
    case 'coinjoin': return stored && wasCoinjoin(tx) ? 'wider coinjoin rule' : null;
    // A backend that does not know this flag stores it for no transaction, so there is nothing to compute.
    case 'post_quantum': return stored ? null : 'no post-quantum flag';
    default: return null;
  }
}

/**
 * Compares the stored flags of a transaction with the ones the backend
 * computes. A deviation has a reason only when a computation the backend is
 * known to have used gives exactly the stored value. For a missing post-quantum
 * flag that computation is the backend without this flag.
 */
export function deviationsOf(stored: bigint, tx: TransactionExtended, height: number): Deviation[] {
  const different = stored ^ Common.setStaticFlags(tx, 0n, height);
  return STATIC_FLAGS.filter((flag) => (different & TransactionFlags[flag]) !== 0n).map((flag) => {
    const isStored = (stored & TransactionFlags[flag]) !== 0n;
    return { flag, stored: isStored, reason: reasonOf(flag, isStored, tx, height) };
  });
}
