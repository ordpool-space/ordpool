/** Bytes of a byte string that are written out; longer ones are shortened and name their length. */
const SHOWN_BYTES = 32;

/** A byte string as hex, shortened after 32 bytes with its full length behind. */
export function printBytes(bytes: Uint8Array): string {
  const shown = Array.from(bytes.subarray(0, SHOWN_BYTES), (b) => b.toString(16).padStart(2, '0')).join('');
  return bytes.length <= SHOWN_BYTES ? shown : `${shown}... (${bytes.length} bytes)`;
}

/**
 * A decoded CBOR value as one line of text. Never throws, whatever the keys
 * of a map are called: a 64-bit integer is written as its digits, a nested
 * byte string as hex, and a value nested too deeply for JSON is named as such.
 */
export function printValue(value: unknown): string {
  if (value === null || value === undefined) { return ''; }
  if (value instanceof Uint8Array) { return printBytes(value); }
  if (typeof value !== 'object') { return String(value); }
  try {
    return JSON.stringify(value, (_key, v: unknown) => typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? printBytes(v) : v);
  } catch {
    return '(nested too deeply to show)';
  }
}
