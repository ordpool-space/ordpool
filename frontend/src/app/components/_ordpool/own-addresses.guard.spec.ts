/**
 * @jest-environment node
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The SDK decides which addresses count as the wallet's own (`ownAddresses`):
 * both orchestrators set it from the connected wallet's ordinals address. A
 * page that passed its own list could declare a foreign address the wallet's,
 * and an asset going there would show as an info line instead of a checkbox.
 * So no shipped frontend source names `ownAddresses` at all.
 */

const APP_ROOT = join(__dirname, '..', '..');

/** Every shipped source under `src/app`: TypeScript and templates, specs and spec helpers excluded. */
function shippedSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { return shippedSources(path); }
    const shipped = /\.(ts|html)$/.test(name) && !/\.spec\.ts$/.test(name) && !/\.spec-(harness|util)\.ts$/.test(name);
    return shipped ? [path] : [];
  });
}

describe('the page never sets ownAddresses', () => {
  const sources = shippedSources(APP_ROOT);

  it('reads the inscribe and mint pages, so a source that names it would be seen', () => {
    const names = sources.map((p) => relative(APP_ROOT, p));
    expect(names).toEqual(expect.arrayContaining([
      join('components', '_ordpool', 'inscribe-mint', 'inscribe-mint.component.ts'),
      join('components', '_ordpool', 'cat21-mint', 'cat21-mint.component.ts'),
    ]));
  });

  it('no shipped source names ownAddresses', () => {
    const naming = sources.filter((p) => /\bownAddresses\b/.test(readFileSync(p, 'utf8'))).map((p) => relative(APP_ROOT, p));
    expect(naming).toEqual([]);
  });
});
