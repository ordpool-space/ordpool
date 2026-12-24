const HOUR = 3600;
const WEEK = 7 * 24 * HOUR;

/** Prices are stored per full hour, and never for one that has not begun. */
export function isPriceTime(time: number, now: number = Date.now() / 1000): boolean {
  return Number.isInteger(time) && time > 0 && time % HOUR === 0 && time <= now;
}

/**
 * Whether a USD price that only one exchange reports fits the prices stored
 * around it. The median of several exchanges outvotes a wrong one; a single
 * value has nobody to outvote it. It fits if it is at most twice and at least
 * half of the nearest stored price before or after it, no further away than a
 * week, which is the widest gap between the stored rows.
 */
export function fitsStoredPrices(time: number, price: number, stored: { time: number; USD: number }[]): boolean {
  let before: { time: number; USD: number } | undefined;
  let after: { time: number; USD: number } | undefined;
  for (const row of stored) {
    if (row.USD <= 0 || Math.abs(row.time - time) > WEEK) { continue; }
    if (row.time <= time && (!before || row.time > before.time)) { before = row; }
    if (row.time > time && (!after || row.time < after.time)) { after = row; }
  }
  return [before, after].some((row) => row !== undefined && price <= row.USD * 2 && price >= row.USD / 2);
}
