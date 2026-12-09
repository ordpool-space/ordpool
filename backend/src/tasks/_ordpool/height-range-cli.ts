/**
 * Entry point of a one-off height-range scan: reads START and END from the
 * environment (both required, never defaulted, START <= END), runs `scan`,
 * exits 0 on success and 1 on failure or bad input. Writes to stderr, not the
 * backend logger, so a scan that needs no backend config does not load it.
 */
export function runHeightRangeScan(name: string, usage: string, scan: (start: number, end: number) => Promise<unknown>): void {
  const start = Number(process.env.START);
  const end = Number(process.env.END);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
    // eslint-disable-next-line no-console
    console.error(`Usage: ${usage}`);
    process.exit(1);
  }
  scan(start, end)
    .then(() => process.exit(0))
    .catch((e) => {
      // eslint-disable-next-line no-console
      console.error(`${name} failed: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    });
}
