import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { createInscribeTransactions, KnownOrdinalWalletType, Network } from 'ordpool-sdk';

/**
 * An inscription that became impossible, as the browser keeps it, and what
 * the node says about it: the wallet put another transaction in the place of
 * the first one, it is in a block, and it sets aside less than the second one
 * spends. Both are really signed, with throwaway keys. Made by the SDK's own builder.
 */
const PAYMENT_KEY = new Uint8Array(32).fill(0x11);
const PARSE = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };
const paymentPublicKey = secp256k1.getPublicKey(PAYMENT_KEY, true);
const payment = btc.p2wpkh(paymentPublicKey, btc.NETWORK);
const ordinals = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0x22)), undefined, btc.NETWORK);
export const PAYMENT_ADDRESS = payment.address ?? '';
export const ORDINALS_ADDRESS = ordinals.address ?? '';

/** The block of the replacement and the tip above it, both behind any six confirmations. */
export const [REPLACED_AT, TIP] = [900_000, 900_100];
/** What the replacement sets aside. */
export const AMOUNT_LEFT = 9_000;

export interface Impossible {
  /** The entry as a page that inscribed stored it (`ordpool-wallet-history-<network>`). */
  entry: ReturnType<typeof entryOf>;
  replacement: { txid: string; hex: string };
  /** `<txid>:<vout>` of what the replacement sets aside. */
  coinOfTheAmount: string;
  oneTimeKey: string;
}

/** `n` picks the coin that paid: the SDK remembers per loaded page which coins it spent, so every case of a spec takes its own. `amount` is what the replacement sets aside. */
export function impossibleInscribe(n = 0, amount = AMOUNT_LEFT): Impossible {
  const coin = { txid: (0xc0 + n).toString(16).padStart(64, 'c'), vout: 0, status: { confirmed: true }, value: 100_000 };
  const built = createInscribeTransactions({
    walletType: KnownOrdinalWalletType.xpub, paymentOutput: coin, paymentPublicKey, paymentAddress: PAYMENT_ADDRESS, recipientAddress: ORDINALS_ADDRESS,
    feeRatePerVbyte: 5, network: Network.Mainnet, body: new TextEncoder().encode('hello'), contentType: 'text/plain', postageSats: 10_000,
  });
  /** The first transaction, signed, with another amount set aside when one is given. */
  const firstWith = (setAside: number | null): { txid: string; hex: string } => {
    const from = btc.Transaction.fromPSBT(built.commitPsbt, PARSE);
    const tx = new btc.Transaction({ ...PARSE, version: from.version, lockTime: from.lockTime });
    tx.addInput({ txid: coin.txid, index: coin.vout, sequence: from.getInput(0).sequence, witnessUtxo: { script: payment.script, amount: BigInt(coin.value) } });
    for (let i = 0; i < from.outputsLength; i++) {
      const { script, amount } = from.getOutput(i);
      if (!script || amount === undefined) { throw new Error('an output without a script or an amount'); }
      tx.addOutput({ script, amount: i === 0 && setAside !== null ? BigInt(setAside) : amount });
    }
    tx.sign(PAYMENT_KEY);
    tx.finalize();
    return { txid: tx.id, hex: tx.hex };
  };
  const replacement = firstWith(amount);
  const oneTimeKey = hex.encode(built.ephemeral.privKey);
  return {
    entry: entryOf(firstWith(null), { txid: built.revealTxid, hex: built.revealHex }, `${coin.txid}:${coin.vout}`, oneTimeKey),
    replacement, oneTimeKey, coinOfTheAmount: `${replacement.txid}:0`,
  };
}

function entryOf(commit: { txid: string; hex: string }, reveal: { txid: string; hex: string }, coin: string, oneTimeKey: string) {
  return {
    v: 2, kind: 'inscribe', createdAt: Date.UTC(2026, 11, 20), recipients: [ORDINALS_ADDRESS], payer: PAYMENT_ADDRESS, ordinalsAddress: ORDINALS_ADDRESS,
    commit, reveal, commitInputs: [coin], inscriptionIds: [`${reveal.txid}i0`], contentId: 'hello', oneTimeKey, status: 'pending',
  };
}

export const parsed = (raw: string): btc.Transaction => btc.Transaction.fromRaw(hex.decode(raw), PARSE);
export const outputOf = (raw: string): { address: string; sats: number } => {
  const { script, amount } = parsed(raw).getOutput(0);
  return { address: btc.Address(btc.NETWORK).encode(btc.OutScript.decode(script ?? new Uint8Array())), sats: Number(amount) };
};

/** Esplora's answers for this inscribe. `known` holds what else the node has taken. */
export function esploraOf({ entry, replacement, coinOfTheAmount }: Impossible, known: ReadonlySet<string>) {
  const spentBy = (txid: string, height: number | null) => ({ spent: true, txid, vin: 0, status: height === null ? { confirmed: false } : { confirmed: true, block_height: height, block_hash: '00'.repeat(32), block_time: 1_750_000_000 } });
  return (path: string): { status: number; body: string } => {
    const ok = (body: unknown) => ({ status: 200, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const [, txid, what = '', vout] = /^\/tx\/([0-9a-f]{64})(\/hex|\/status|\/outspend\/(\d+))?$/.exec(path) ?? [];
    if (path === '/blocks/tip/height') { return ok(String(TIP)); }
    if (vout !== undefined) {
      const outpoint = `${txid}:${vout}`;
      const [back] = known;
      if (entry.commitInputs.includes(outpoint)) { return ok(spentBy(replacement.txid, REPLACED_AT)); }
      return ok(outpoint === coinOfTheAmount && back ? spentBy(back, null) : { spent: false });
    }
    if (txid === replacement.txid) {
      if (what === '/hex') { return ok(replacement.hex); }
      return ok(what ? { confirmed: true, block_height: REPLACED_AT } : { txid, status: { confirmed: true, block_height: REPLACED_AT } });
    }
    if (txid && known.has(txid)) { return ok(what ? { confirmed: false } : { txid, status: { confirmed: false } }); }
    return { status: 404, body: 'Transaction not found' };
  };
}
