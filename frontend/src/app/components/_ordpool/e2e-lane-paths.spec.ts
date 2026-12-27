/**
 * The three regtest lanes that sign with real wallets start only when a push
 * touches a path they list. This check follows the source from the pages they
 * open and from the specs they run, and fails when a file on that way starts
 * no lane: a change to it would reach main without its wallet tests.
 *
 * Followed are the ordpool folders, the page shell and the shared components
 * it shows. A file that is loaded on demand (`import()`) is not part of the
 * forms. Upstream's own files stay out on purpose, see the workflows.
 */
import * as fs from 'fs';
import * as path from 'path';

const FRONTEND = path.join(__dirname, '..', '..', '..', '..');
const COMPONENTS = 'src/app/components/';
const LANES = ['e2e-regtest-mint', 'e2e-regtest-mint-cat21wallet', 'e2e-regtest-inscribe-dirty-matrix'];
/** Every lane opens both forms inside the page shell and connects a wallet. */
const PAGES = ['_ordpool/cat21-mint/cat21-mint', '_ordpool/inscribe-mint/inscribe-mint', '_ordpool/wallet-connect/wallet-connect', 'master-page/master-page']
  .map((c) => `${COMPONENTS}${c}.component.ts`);
/** A change here has to start the lanes. */
const COVERED = [`${COMPONENTS}_ordpool/`, `${COMPONENTS}master-page/`, 'src/app/services/ordinals/', 'e2e/regtest/'];
const FOLLOWED = [...COVERED, 'src/app/shared/components/'];

/** The short names of tsconfig.app.json, `paths`. */
const ALIAS = [['@app/', 'src/app/'], ['@components/', COMPONENTS], ['@interfaces/', 'src/app/interfaces/'], ['@environments/', 'src/environments/']] as const;

const read = (file: string): string => fs.readFileSync(path.join(FRONTEND, file), 'utf8');
const isFile = (file: string): boolean => fs.existsSync(path.join(FRONTEND, file)) && fs.statSync(path.join(FRONTEND, file)).isFile();

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(FRONTEND, dir), { withFileTypes: true }).flatMap((entry) => {
    const full = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) { return sources(full); }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

/** The component file behind each element selector. */
const elements = new Map(sources('src/app').flatMap((file) =>
  Array.from(read(file).matchAll(/selector:\s*['"`]([^'"`]+)/g)).flatMap((m) => m[1].split(',').map((s) => [s.trim(), file] as const))));

function neededBy(file: string): string[] {
  const text = read(file);
  const ends = file.endsWith('.scss') ? ['', '.scss'] : ['', '.ts', '/index.ts'];
  const whole = (name: string): string => ALIAS.reduce((n, [short, dir]) => (n.startsWith(short) ? dir + n.slice(short.length) : n), name);
  const beside = (name: string): string[] => ends.map((end) => (name.startsWith('.') || !whole(name).startsWith('src/') ? path.posix.join(path.posix.dirname(file), name + end) : whole(name) + end)).filter(isFile).slice(0, 1);
  const named = [/(?:from|import)\s*['"]([.@][^'"]+)['"]/g, /@(?:use|import)\s+['"](\.[^'"]+)['"]/g].flatMap((re) => Array.from(text.matchAll(re)).map((m) => m[1]));
  const own = Array.from(text.matchAll(/(?:templateUrl|styleUrls?):\s*\[?([^\]\n]+)/g)).flatMap((m) => Array.from(m[1].matchAll(/['"]([^'"]+)['"]/g)).map((n) => n[1]));
  const shown = Array.from(text.matchAll(/<([a-z]+-[a-z0-9-]+)/g)).map((m) => elements.get(m[1]) ?? '').filter((f) => f !== '');
  return [...[...named, ...own].flatMap(beside), ...shown];
}

function reachedFrom(roots: string[]): string[] {
  const seen = new Set(roots);
  for (const file of seen) {
    neededBy(file).filter((f) => FOLLOWED.some((dir) => f.startsWith(dir))).forEach((f) => seen.add(f));
  }
  return [...seen].filter((f) => COVERED.some((dir) => f.startsWith(dir)));
}

const workflow = (lane: string): string => fs.readFileSync(path.join(FRONTEND, '..', '.github', 'workflows', `${lane}.yml`), 'utf8');
const listed = (lane: string): string[] => {
  const push = /^ {2}push:\n((?: {4}.*\n|\n)+)/m.exec(workflow(lane))?.[1] ?? '';
  return Array.from(push.matchAll(/^ {6}- '([^']+)'/gm)).map((m) => m[1]);
};

function isListed(file: string, paths: string[]): boolean {
  const full = `frontend/${file}`;
  return paths.some((p) => p === full
    || (p.endsWith('/**') && full.startsWith(p.slice(0, -2)))
    || (p.endsWith('/*') && path.posix.dirname(full) === p.slice(0, -2)));
}

describe('the wallet lanes start for every file their pages and specs are made of', () => {
  it('follows more than the pages themselves', () => {
    const reached = reachedFrom(PAGES);
    for (const known of ['open-sends/open-sends.service.ts', 'wallet-ask/wallet-ask.component.ts', 'calm-form.ts', 'family-footer/family-footer.component.html']) {
      expect(reached).toContain(`${COMPONENTS}_ordpool/${known}`);
    }
  });

  it.each(LANES)('%s', (lane) => {
    const specs = [...new Set(Array.from(workflow(lane).matchAll(/e2e\/regtest\/[a-z0-9-]+\.e2e\.spec\.ts/g)).map((m) => m[0]))];
    expect(specs.length).toBeGreaterThan(0);
    const paths = listed(lane);
    expect(reachedFrom([...PAGES, ...specs]).filter((f) => !isListed(f, paths)).sort()).toEqual([]);
  });
});
