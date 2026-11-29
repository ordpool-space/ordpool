/**
 * HQ FORM-CONCEPT.md: the middle dot "·" as a separator and the em dash "—"
 * appear nowhere in Ordpool's own frontend code, in a template, a string, a
 * tooltip or a comment. Upstream mempool files are outside the scanned
 * directories. Specs are left out: they quote what a page shows, including
 * text the SDK renders.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOTS = [
  __dirname,
  path.join(__dirname, '..', 'block-overview-graph', '_ordpool'),
];
const BANNED = /[·—]/;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { return sources(full); }
    return /\.(ts|html|scss)$/.test(entry.name) && !/\.spec\.ts$|spec-harness\.ts$/.test(entry.name) ? [full] : [];
  });
}

describe('no middle dot and no em dash in _ordpool code', () => {
  it('finds neither U+00B7 nor U+2014 in any template, stylesheet or source file', () => {
    const files = ROOTS.flatMap(sources);
    expect(files.length).toBeGreaterThan(50);
    const hits = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${path.relative(path.join(__dirname, '..'), file)}:${i + 1}` }))
      .filter(({ line }) => BANNED.test(line))
      .map(({ at, line }) => `${at}: ${line.trim()}`));
    expect(hits).toEqual([]);
  });
});
