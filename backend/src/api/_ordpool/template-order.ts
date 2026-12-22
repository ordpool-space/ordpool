/**
 * The template order of a projected block, sent along with its delta.
 *
 * A delta lists what was added, removed and changed, but not where the
 * transactions stand. A receiver that applies it has the block in its
 * reference order: the previous transactions it keeps, in their previous
 * order, followed by the added ones in the order the delta lists them. The
 * template usually differs (an added transaction with a high fee rate is
 * selected early), so the delta carries the template order relative to that
 * reference.
 *
 * Encoding: flat pairs `[start, length, start, length, ...]`, each a run of
 * consecutive reference positions; the runs, read in turn, give the template
 * order. An update moves few transactions, so a block of thousands of
 * transactions needs few runs.
 */

/**
 * The runs that turn the reference order into `next`, the block's new
 * template order. `undefined` when the reference order already is the
 * template order, or when `next` is not the reference's transactions (the
 * receiver then keeps its reference order).
 *
 * @param prev the block's previous txids, in their previous order
 * @param next the block's txids, in the new template order
 * @param added the added txids, in the order the delta lists them
 */
export function templateOrderRuns(prev: readonly string[], next: readonly string[], added: readonly string[]): number[] | undefined {
  const inNext = new Set(next);
  const reference = prev.filter((txid) => inNext.has(txid)).concat(added);
  if (reference.length !== next.length) {
    return undefined;
  }
  const position = new Map<string, number>();
  reference.forEach((txid, i) => position.set(txid, i));

  const runs: number[] = [];
  let start = -1;
  let length = 0;
  for (const txid of next) {
    const p = position.get(txid);
    if (p === undefined) {
      return undefined;
    }
    if (length > 0 && p === start + length) {
      length++;
      continue;
    }
    if (length > 0) {
      runs.push(start, length);
    }
    start = p;
    length = 1;
  }
  if (length > 0) {
    runs.push(start, length);
  }
  const identity = runs.length === 0 || (runs.length === 2 && runs[0] === 0 && runs[1] === reference.length);
  return identity ? undefined : runs;
}
