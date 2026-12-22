/**
 * Reads the template order a projected-block delta carries (`ordpoolOrder`,
 * written by the backend's api/_ordpool/template-order.ts).
 *
 * After applying a delta the receiver has the block in its reference order:
 * the transactions it kept, in their previous order, then the added ones in
 * the order the delta lists them. The delta's runs, flat pairs
 * `[start, length, ...]` of consecutive reference positions, give the
 * template order.
 *
 * Returns the txids in template order, or null when the runs do not fit the
 * reference (a receiver out of step); the reference order then stays.
 */
export function applyTemplateOrder(reference: readonly string[], runs: readonly number[]): string[] | null {
  if (runs.length % 2 !== 0) {
    return null;
  }
  const order: string[] = [];
  const used = new Uint8Array(reference.length);
  for (let r = 0; r < runs.length; r += 2) {
    const start = runs[r];
    const length = runs[r + 1];
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 1 || start + length > reference.length) {
      return null;
    }
    for (let i = start; i < start + length; i++) {
      if (used[i]) {
        return null;
      }
      used[i] = 1;
      order.push(reference[i]);
    }
  }
  return order.length === reference.length ? order : null;
}
