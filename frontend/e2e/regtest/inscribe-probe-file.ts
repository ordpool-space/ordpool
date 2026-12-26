import fs from 'node:fs';
import path from 'node:path';

const PROBE_PATH = path.resolve(__dirname, 'fixtures/inscribe-probe.svg');

/**
 * The probe SVG with another two-digit label: a content of its own with the
 * length of the original, so envelope, fee and coin choice are the same. A test
 * that inscribes after another one in the same browser takes one of these: the
 * page asks for a tick before the same file goes out again (the case has its
 * own test in e2e/form/open-sends).
 */
export function otherProbeFile(label: number): { name: string; mimeType: string; buffer: Buffer } {
  const original = fs.readFileSync(PROBE_PATH);
  const buffer = Buffer.from(original.toString('utf8').replace('>21</text>', `>${label}</text>`));
  if (buffer.length !== original.length || buffer.equals(original)) {
    throw new Error(`label ${label} must give a file that differs from ${PROBE_PATH} and has its length`);
  }
  return { name: path.basename(PROBE_PATH), mimeType: 'image/svg+xml', buffer };
}
