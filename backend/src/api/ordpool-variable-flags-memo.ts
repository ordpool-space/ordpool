import { getOtsFlag } from './ordpool-ots-flag';

/**
 * Memo for the variable-bits path of `Common.getTransactionFlags`.
 *
 * Once `tx.flags` carries the static flags (computed once per tx, ordpool-parser
 * included), `getTransactionFlags` takes its early return and its result is a pure
 * function of exactly these inputs:
 *
 *   - `tx.flags`                       (the stored flags string it starts from)
 *   - `tx.ancestors?.length > 0`       (`cpfp_child`)
 *   - `tx.descendants?.length > 0`     (`cpfp_parent`)
 *   - `!!tx.replacement`               (`replacement`)
 *   - OTS membership of `tx.txid`      (`ordpool_ots`, see ordpool-ots-flag.ts)
 *
 * The projected mempool blocks classify every projected tx on every poll (about
 * 22k txs on a full mempool), and almost none of these inputs change between polls.
 * The memo returns the earlier result when all five inputs are equal, so the
 * result is still the one `getTransactionFlags` computed for these inputs: no
 * second source of flags, no field on the tx. Keyed by the tx object in a
 * WeakMap, so an evicted tx takes its entry with it.
 *
 * Only the early-return path is memoised. A tx without `tx.flags` always runs
 * the full computation.
 */
interface VariableFlagsEntry {
  flags: string;
  cpfpChild: boolean;
  cpfpParent: boolean;
  replacement: boolean;
  ots: boolean;
  result: string;
}

interface VariableFlagsTx {
  txid: string;
  flags?: string;
  ancestors?: unknown[];
  descendants?: unknown[];
  replacement?: boolean;
}

const memo = new WeakMap<object, VariableFlagsEntry>();

/** The memoised result for these exact inputs, or undefined. */
export function lookupVariableFlags(tx: VariableFlagsTx): string | undefined {
  if (!tx.flags) {
    return undefined;
  }
  const entry = memo.get(tx);
  if (entry === undefined
    || entry.flags !== tx.flags
    || entry.cpfpChild !== !!tx.ancestors?.length
    || entry.cpfpParent !== !!tx.descendants?.length
    || entry.replacement !== !!tx.replacement
    || entry.ots !== (getOtsFlag(tx.txid) !== 0n)) {
    return undefined;
  }
  return entry.result;
}

/** Remembers the result `getTransactionFlags` returned on its early-return path for the tx's current inputs. */
export function storeVariableFlags(tx: VariableFlagsTx, result: string): void {
  if (!tx.flags) {
    return;
  }
  memo.set(tx, {
    flags: tx.flags,
    cpfpChild: !!tx.ancestors?.length,
    cpfpParent: !!tx.descendants?.length,
    replacement: !!tx.replacement,
    ots: getOtsFlag(tx.txid) !== 0n,
    result,
  });
}
