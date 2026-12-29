import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Transactions come from our own backend. A foreign explorer would learn which
 * transaction a visitor looks at, and nobody here can check its answers. So no
 * source of the website names one of these hosts: not the app, not its
 * environments, not the served files, not the dev proxies.
 */

const FRONTEND = join(__dirname, '..', '..');
const FOREIGN = /\b(blockstream\.info|blockchain\.info|blockchair\.com)\b/i;

/** Sources under `dir`, specs excluded: this one has to name the hosts. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { return sourcesUnder(path); }
    return /\.(ts|html|js|mjs|json|webmanifest)$|^_(redirects|headers)$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });
}

/** Next to package.json: the dev proxies and the scripts that write the config the website reads. */
const besidePackageJson = readdirSync(FRONTEND)
  .filter((name) => /\.(js|json)$/.test(name) && name !== 'package-lock.json')
  .map((name) => join(FRONTEND, name));

describe('the website asks no foreign explorer', () => {
  const sources = [...sourcesUnder(join(FRONTEND, 'src')), ...besidePackageJson];

  it('reads the places a host can stand in', () => {
    expect(sources.map((p) => relative(FRONTEND, p))).toEqual(expect.arrayContaining([
      join('src', 'app', 'app.module.ts'),
      join('src', 'app', 'services', 'ordinals', 'digital-artifacts-fetcher.service.ts'),
      join('src', 'environments', 'environment.prod.ts'),
      join('src', 'index.ordpool.html'),
      join('src', '_redirects'),
      'proxy.conf.local-esplora.js',
    ]));
  });

  it('no source names blockstream.info, blockchain.info or blockchair.com', () => {
    const naming = sources.filter((p) => FOREIGN.test(readFileSync(p, 'utf8'))).map((p) => relative(FRONTEND, p));
    expect(naming).toEqual([]);
  });
});
