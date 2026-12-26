/**
 * FAMILY_UX.md "One format per kind of value, from the SDK": Ordpool's own
 * templates and code shorten, group and date values only through the SDK
 * (`formats.pipe.ts`, `moment.component.ts`), never with Angular's locale
 * pipes, mempool's `shortenString` or by hand.
 */
import * as fs from 'fs';
import * as path from 'path';

const BY_HAND: [string, RegExp][] = [
  ['the number pipe', /\|\s*number\b/],
  ['the date pipe', /\|\s*date\b/],
  ['the shortenString pipe', /\|\s*shortenString\b/],
  ['an identifier cut by hand', /\.(slice|substring)\(0, ?\d+\)\s*\}\}/],
  ['a count without grouping', /\{\{\s*[\w.?]*\.amounts\.\w+\s*\}\}/],
  ['digits grouped with a comma', />[^<]*(?<![\d.,])\d{1,3}(,\d{3})+(?![\d,])/],
  ['a number in the reader\'s locale', /\btoLocale(Date|Time)?String\(/],
];

/** File and what it may do by hand, with the reason. An entry that no longer applies fails. */
const LISTED: Record<string, string> = {
  'digital-artifact-viewer/runestone-viewer/big-int-formatter.pipe.ts: a number in the reader\'s locale': 'used by no template',
  'digital-artifact-viewer/runestone-viewer/divisibility-pipe.ts: a number in the reader\'s locale': 'used by no template',
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { return sources(full); }
    return /\.(ts|html)$/.test(entry.name) && !/\.spec\.ts$/.test(entry.name) ? [full] : [];
  });
}

// In code `| number` is a type; a pipe stands between double braces or in a binding of a template.
const byHand = (text: string, isTemplate = true): string[] => BY_HAND
  .filter(([name, pattern]) => (isTemplate || !/ pipe$| without grouping$| a comma$/.test(name)) && pattern.test(text)).map(([name]) => name);

describe('one format per kind of value', () => {
  it.each([
    ['{{ n | number }}', 'the number pipe'],
    ["{{ n | number:'1.0-0' }}", 'the number pipe'],
    ["{{ at | date:'medium' }}", 'the date pipe'],
    ['{{ id | shortenString : 13 }}', 'the shortenString pipe'],
    ['{{ p.id.slice(0, 12) }}…', 'an identifier cut by hand'],
    ['{{ ordpoolStats.amounts.runeMint }}', 'a count without grouping'],
    ['<p>Block 981,079 shows a package', 'digits grouped with a comma'],
    ["return h.toLocaleString('en-US');", 'a number in the reader\'s locale'],
  ])('recognises %s', (text, name) => {
    expect(byHand(text)).toEqual([name]);
  });

  it.each(['blockchain-blocks', 'mempool-blocks'])('the timeline cubes of %s count through the SDK', (name) => {
    const template = fs.readFileSync(path.join(__dirname, '..', name, `${name}.component.html`), 'utf8');
    const labels = template.match(/<span class="num( big)?">\{\{[^}]*\}\}<\/span>/g) ?? [];
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.filter((label) => !/\| ordpoolCount \}\}/.test(label))).toEqual([]);
  });

  it('no template and no code formats by hand, but for the listed ones', () => {
    const files = sources(__dirname);
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) => byHand(fs.readFileSync(file, 'utf8'), file.endsWith('.html')).map((name) => `${path.relative(__dirname, file)}: ${name}`));
    expect(found.sort()).toEqual(Object.keys(LISTED).sort());
  });
});
