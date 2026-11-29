/**
 * FAMILY_UX, "Sharp corners on all three sites": no rounded corners in
 * Ordpool's own frontend code. A border-radius is 0, or 50% for a circle (a
 * radio dot, a round logo); Bootstrap's own radius variables are 0 in
 * styles-ordpool-overrides2.scss, and no template asks for a `rounded` class.
 * Upstream mempool files are outside the scanned directories.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOTS = [
  __dirname,
  path.join(__dirname, '..', 'block-overview-graph', '_ordpool'),
];
const RADIUS = /border-radius\s*:\s*([^;"'}]+)/g;
const ALLOWED = /^(0|0px|50%)(\s*!important)?$/;
const ROUNDED_CLASS = /class="[^"]*\brounded(-[a-z0-9]+)?\b[^"]*"/;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { return sources(full); }
    return /\.(scss|html|ts)$/.test(entry.name) && !/\.spec\.ts$|spec-harness\.ts$/.test(entry.name) ? [full] : [];
  });
}

describe('sharp corners in _ordpool code', () => {
  it('has no border-radius other than 0 or 50%, and no rounded class', () => {
    const files = ROOTS.flatMap(sources);
    expect(files.filter((f) => f.endsWith('.scss')).length).toBeGreaterThan(10);
    const hits = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => {
      const at = `${path.relative(path.join(__dirname, '..'), file)}:${i + 1}`;
      const radii = Array.from(line.matchAll(RADIUS)).map((m) => m[1].trim()).filter((v) => !ALLOWED.test(v));
      return [
        ...radii.map((v) => `${at}: border-radius ${v}`),
        ...(ROUNDED_CLASS.test(line) ? [`${at}: rounded class`] : []),
      ];
    }));
    expect(hits).toEqual([]);
  });
});
