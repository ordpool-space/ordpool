import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA, pubSchnorr } from '@scure/btc-signer/utils';

/** bitcoind and the wallet that pays. */
export interface Node {
  rpc(...args: string[]): string;
  wallet: string;
}

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const KEYS = [1, 2, 3].map((i) => new Uint8Array(32).fill(i));
const PUBKEYS = KEYS.map((key) => pubECDSA(key));
const AMOUNT = 10_000n;
/** What a spend leaves for its own output, the rest is fee. */
const LEFT = 5_000n;

const multisig = btc.p2ms(1, PUBKEYS.slice(0, 2));
const inP2sh = btc.p2sh(multisig, REGTEST);
const inP2wsh = btc.p2wsh(btc.p2ms(2, PUBKEYS), REGTEST);
const keyPath = btc.p2tr(pubSchnorr(KEYS[0]), undefined, REGTEST);
/** A Taproot output anyone can spend over its script path: the script is OP_TRUE. */
const scriptPath = btc.p2tr(pubSchnorr(KEYS[1]), { script: Uint8Array.of(0x51) }, REGTEST, true);

/** The outputs that are created and spent in the block, by what they are. */
const SPENT = {
  anchor: hex.decode('51024e73'),
  empty: new Uint8Array(),
  'script without a type': hex.decode('51'),
  // Version 3: on regtest rbitcoin gives version 2 the meaning of the BIP 360 draft and refuses a spend without a witness.
  'future witness version': hex.decode(`5320${'11'.repeat(32)}`),
  'taproot key path': keyPath.script,
  'taproot script path': scriptPath.script,
  'taproot with an annex': scriptPath.script,
  'multisig in p2sh': inP2sh.script,
  'multisig in p2wsh': inP2wsh.script,
  'bare multisig': multisig.script,
};
export type Spend = keyof typeof SPENT;

/** Outputs that stay unspent. Bitcoin Core calls all but the first nonstandard. */
const UNSPENT = [
  '6a0568656c6c6f',
  '6aac', // OP_RETURN and something that is not a push
  `2105${'11'.repeat(32)}ac`, // the length of a public key with a first byte no key has
  '0003aabbcc', // a witness program of version 0 with a length it does not have
  '51ae', // ends like a multisig and is none
].map((script) => hex.decode(script));

function unlock(kind: Spend): { scriptSig?: Uint8Array; witness?: Uint8Array[] } {
  const [[controlBlock, leaf]] = scriptPath.tapLeafScript ?? [];
  // The leaf is the script and its version.
  const open = [leaf.subarray(0, -1), btc.TaprootControlBlock.encode(controlBlock)];
  switch (kind) {
    case 'empty': return { scriptSig: Uint8Array.of(0x51) };
    case 'taproot script path': return { witness: open };
    case 'taproot with an annex': return { witness: [...open, hex.decode('50aabb')] };
    default: return {};
  }
}

/** A transaction that needs no signature. */
function encode(txid: string, index: number, { scriptSig = new Uint8Array(), witness }: ReturnType<typeof unlock>): string {
  return hex.encode(btc.RawTx.encode({
    version: 2, segwitFlag: witness !== undefined, lockTime: 0, witnesses: witness && [witness],
    inputs: [{ txid: hex.decode(txid), index, finalScriptSig: scriptSig, sequence: 0xffffffff }],
    outputs: [{ amount: LEFT, script: btc.p2wpkh(PUBKEYS[2], REGTEST).script }],
  }));
}

function sign(input: Parameters<btc.Transaction['addInput']>[0], keys: Uint8Array[], outputs: { script: Uint8Array; amount: bigint }[]): { txid: string; raw: string } {
  const tx = new btc.Transaction({ allowUnknownOutputs: true, disableScriptCheck: true, allowLegacyWitnessUtxo: true });
  tx.addInput(input);
  outputs.forEach((output) => tx.addOutput(output));
  keys.forEach((key) => tx.signIdx(key, 0));
  tx.finalize();
  return { txid: tx.id, raw: hex.encode(tx.extract()) };
}

/**
 * Mines a block in which one transaction creates an output of every kind and
 * others spend them, one kind each, and which has a coinbase like every block.
 * bitcoind relays most of these transactions to nobody, so they go straight
 * into the block.
 */
export function mineEveryScript({ rpc, wallet }: Node): { hash: string; created: string; spends: Record<Spend, string> } {
  const pay = btc.p2wpkh(PUBKEYS[0], REGTEST);
  const funding = rpc(wallet, 'sendtoaddress', pay.address ?? '', '0.01');
  const miner = rpc(wallet, 'getnewaddress', '', 'bech32');
  rpc(wallet, 'generatetoaddress', '1', miner);
  const { vout } = JSON.parse(rpc('getrawtransaction', funding, 'true')) as { vout: { n: number; scriptPubKey: { hex: string } }[] };
  const index = vout.findIndex((out) => out.scriptPubKey.hex === hex.encode(pay.script));

  const kinds = Object.keys(SPENT) as Spend[];
  const create = sign(
    { txid: funding, index, witnessUtxo: { script: pay.script, amount: 1_000_000n } }, [KEYS[0]],
    [...kinds.map((kind) => ({ script: SPENT[kind], amount: AMOUNT })), ...UNSPENT.map((script) => ({ script, amount: 0n }))],
  );
  const signed: Partial<Record<Spend, [object, Uint8Array[]]>> = {
    'taproot key path': [keyPath, [KEYS[0]]],
    'multisig in p2sh': [inP2sh, [KEYS[0]]],
    'multisig in p2wsh': [inP2wsh, [KEYS[0], KEYS[1]]],
    'bare multisig': [{}, [KEYS[1]]],
  };
  const raws = kinds.map((kind, i) => {
    const how = signed[kind];
    return how
      ? sign({ ...how[0], txid: create.txid, index: i, witnessUtxo: { script: SPENT[kind], amount: AMOUNT } }, how[1], [{ script: pay.script, amount: LEFT }]).raw
      : encode(create.txid, i, unlock(kind));
  });
  const { hash } = JSON.parse(rpc('generateblock', miner, JSON.stringify([create.raw, ...raws]))) as { hash: string };
  const [, created, ...spends] = (JSON.parse(rpc('getblock', hash)) as { tx: string[] }).tx;
  return { hash, created, spends: Object.fromEntries(kinds.map((kind, i) => [kind, spends[i]])) as Record<Spend, string> };
}
