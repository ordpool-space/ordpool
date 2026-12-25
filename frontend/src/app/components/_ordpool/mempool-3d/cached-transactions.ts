import { Transaction } from '@interfaces/electrs.interface';

/** Transactions kept, the most recent last. */
const KEPT = 64;

/**
 * Full transactions, each asked for once while it is among the last `max`. Asked for again:
 * a failed one, and one that `settled` refuses (a mined one electrs still calls unconfirmed).
 */
export function cachedTransactions(fetchTx: (txid: string) => Promise<Transaction>, settled: (tx: Transaction) => boolean = () => true, max = KEPT): (txid: string) => Promise<Transaction> {
  const kept = new Map<string, Promise<Transaction>>();
  return (txid) => {
    let tx = kept.get(txid);
    if (!tx) {
      tx = fetchTx(txid);
      kept.set(txid, tx);
      tx.then((t) => { if (!settled(t)) kept.delete(txid); }, () => kept.delete(txid));
      if (kept.size > max) kept.delete(kept.keys().next().value as string);
    }
    return tx;
  };
}
