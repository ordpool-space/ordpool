/**
 * @test-kind contract
 * Real:   every template and source file of Ordpool's own pages, read from disk
 * Proves: a sat amount in one of them has its fiat half beside it, or stands in the list of those that go without, with the reason (HQ FAMILY_UX.md, "Money is")
 * Not:    amounts inside a sentence the SDK wrote, and whether the fiat half is the right one: the component specs pin that
 */
import * as fs from 'fs';
import * as path from 'path';

/** Amounts without a fiat half, by file and expression. An entry nothing matches any more is a failure too. */
const ALONE: Record<string, Record<string, string>> = {
  'block-layout-article/block-layout-article.component.html': {
    'row.upTo | ordpoolCount': 'the upper bound of a size class, no amount of a transaction',
  },
  'block-layout-article/block-layout-demo.component.html': {
    's.tx.fee / s.tx.vsize': 'a fee rate',
    'sat(s.tx.value)': 'an invented example, nobody pays it',
  },
  'cat21-mint/cat21-mint.component.html': {
    'cfeeRate.value': 'a fee rate',
    'sat(total)': 'the button right under the cost line that shows both',
  },
  'digital-artifact-viewer/atomical-viewer/atomical-viewer.component.html': {
    'entry.value': 'an argument of the atomical, no amount of bitcoin',
  },
  'inscribe-mint/inscribe-mint.component.html': {
    'cfeeRate.value': 'a fee rate',
    'sat(pad.shortfallSats)': 'how far a coin is below a technical minimum',
  },
};

/** Lines of code that write an amount themselves, by file. */
const WRITTEN_IN_CODE: Record<string, Record<string, string>> = {
  'cat21-mint/cat21-mint.component.ts': { 'readonly sat = formatSatAmount;': 'what the template calls, which is checked above' },
  'inscribe-mint/inscribe-mint.component.ts': { 'readonly sat = formatSatAmount;': 'what the template calls, which is checked above' },
  'block-layout-article/block-layout-demo.component.ts': { 'readonly sat = formatSatAmount;': 'what the template calls, which is checked above' },
  'cube-world/cube-face-content.ts': {
    'if (isSatAmount(tx.value)) rows.push({ label: \'Value\', value: formatSatAmount(tx.value), fiat: fiat(tx.value) });': 'carries its fiat half',
    'if (isSatAmount(tx.fee)) rows.push({ label: \'Fee\', value: formatSatAmount(tx.fee), fiat: fiat(tx.fee) });': 'carries its fiat half',
  },
  'digital-artifact-viewer/counterparty-viewer/counterparty-viewer.component.ts': {
    'btcpay:             \'BTC payment for a matched DEX order\',': 'the name of a message type, no amount',
  },
};

const ROOTS = [__dirname, path.join(__dirname, '..', 'block-overview-graph', '_ordpool')];

function sources(dir: string, kind: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { return sources(full, kind); }
    return kind.test(entry.name) && !/\.spec\.ts$|spec-harness\.ts$/.test(entry.name) ? [full] : [];
  });
}

const nameOf = (file: string): string => path.relative(__dirname, file);
const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The amounts a template shows without their fiat half. */
function aloneIn(template: string): string[] {
  const html = template.replace(/<!--[\s\S]*?-->/g, '');
  const converted = (amount: string): boolean => {
    const compact = squeeze(html).replace(/ /g, '');
    const wanted = amount.replace(/\s/g, '');
    return [`,${wanted})`, `[value]="${wanted}"`].some((end) => compact.split(end).slice(0, -1)
      .some((before) => /(\b(fiat|money)\([^()]*|<app-fiat[^>]*)$/.test(before)));
  };
  return Array.from(html.matchAll(/\{\{([\s\S]*?)\}\}|\[satoshis\]="([^"]*)"/g)).flatMap((m) => {
    const expression = squeeze(m[1] ?? m[2]);
    if (m[2] !== undefined) { return converted(expression) ? [] : [expression]; }
    if (/^(money|fiat)\(/.test(expression)) { return []; }
    const inSats = /^sat\(([\s\S]*)\)$/.exec(expression);
    if (inSats) { return converted(inSats[1]) ? [] : [expression]; }
    const unitFollows = /^(?:&nbsp;|\s|<[^>]*>)*(?:sats|BTC)\b/.test(html.slice(m.index + m[0].length));
    return unitFollows || /\bfee\b|\bvalue\b|[sS]ats\b/.test(expression.replace(/'[^']*'/g, '')) ? [expression] : [];
  });
}

/** The lines of code that write an amount with its unit. */
function writtenIn(code: string): string[] {
  return code.split('\n').map((l) => l.trim())
    .filter((l) => !/^(\/\/|\*|\/\*|import )/.test(l) && /\}\s*(sats|BTC)\b|['"`]\s*(sats|BTC)\b|\bformat(SatAmount|InSats|BitcoinAmount)\b|\bsatAmountParts\b/.test(l));
}

/** What was found and is not listed, and what is listed and was not found. */
function compare(found: Map<string, string[]>, listed: Record<string, Record<string, string>>): { unexplained: string[]; stale: string[] } {
  const all = [...found].flatMap(([file, what]) => what.map((w) => `${file}: ${w}`));
  const known = Object.entries(listed).flatMap(([file, what]) => Object.keys(what).map((w) => `${file}: ${w}`));
  return { unexplained: all.filter((f) => !known.includes(f)), stale: known.filter((k) => !all.includes(k)) };
}

describe('a sat amount has its fiat half beside it', () => {
  it('in every template, but for the listed ones', () => {
    const files = ROOTS.flatMap((r) => sources(r, /\.html$/));
    expect(files.length).toBeGreaterThan(20);
    const found = new Map(files.map((f) => [nameOf(f), aloneIn(fs.readFileSync(f, 'utf8'))]));
    expect(compare(found, ALONE)).toEqual({ unexplained: [], stale: [] });
  });

  it('and no other code writes an amount', () => {
    const files = ROOTS.flatMap((r) => sources(r, /\.ts$/));
    expect(files.length).toBeGreaterThan(50);
    const found = new Map(files.map((f) => [nameOf(f), writtenIn(fs.readFileSync(f, 'utf8'))]));
    expect(compare(found, WRITTEN_IN_CODE)).toEqual({ unexplained: [], stale: [] });
  });

  it.each([
    ['a bare amount', '<td>{{ row.fee }}</td>', ['row.fee']],
    ['an amount with its unit', '{{ n }}&nbsp;sats', ['n']],
    ['an amount with the unit in a tag', '{{ n }} <span class="unit">BTC</span>', ['n']],
    ['sats without the half', '{{ sat(cost.total) }}', ['sat(cost.total)']],
    ['the half of another amount', '{{ sat(cost.total) }} {{ fiat(x.fiat, cost.fee) }}', ['sat(cost.total)']],
    ['app-amount alone', '<app-amount [satoshis]="fees.mints"></app-amount>', ['fees.mints']],
  ])('finds %s', (_, template, alone) => {
    expect(aloneIn(template)).toEqual(alone);
  });

  it.each(['formatSatAmount(fee)', 'formatInSats(limit)', 'satAmountParts(fee).amount', '`${n} sats`'])('finds an amount written in code by %s', (code) => {
    expect(writtenIn(`const shown = ${code};`)).toEqual([`const shown = ${code};`]);
  });

  it.each([
    ['money', '{{ money(x.fiat, coin.value) }}'],
    ['sats beside their half', '{{ sat(a(b.fee)) }} <ng-container *ngIf="fiat(x.fiat, a(b.fee)) as amount">({{ amount }})</ng-container>'],
    ['app-amount beside app-fiat', '<app-amount [satoshis]="fees.mints"></app-amount> <app-fiat [blockConversion]="c" [value]="fees.mints"></app-fiat>'],
    ['a fee rate', '{{ row.feerate }} sat/vB'],
    ['a count', '{{ amounts.cat21Mint }}'],
  ])('accepts %s', (_, template) => {
    expect(aloneIn(template)).toEqual([]);
  });
});
