/**
 * @test-kind unit
 * Real:   the app's own routes with every lazily loaded module, in the configuration ordpool.space is built with; the shipped _redirects, 404.html and artifact script
 * Faked:  the chart library (no route depends on it); the builds are small folders on disk
 * Proves: every page of the app has its lines in _redirects, so 404.html never answers one; a missing file does get the 404; exactly one earlier generation of hashed files is kept
 * Not:    how Cloudflare Pages itself applies the rules
 */
import { ROUTES, Routes } from '@angular/router';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

jest.mock('@environments/environment', () => jest.requireActual('@environments/environment.prod'));
jest.mock('@app/graphs/echarts', () => ({ echarts: {} }));

const root = join(__dirname, '..', '..');
const { keepPrevious, problemsOf, readRules, ruleFor } = jest.requireActual(join(root, 'ordpool-artifact.js'));
type Rule = { from: string; to: string; status: number };

const redirects = readFileSync(join(root, 'src', '_redirects'), 'utf8');
const rules: Rule[] = readRules(redirects);
const pages = rules.filter((r) => r.status === 200);

type Declared = { providers?: unknown[]; imports?: unknown[] };
type ModuleLike = { ngModule?: ModuleLike; providers?: unknown[]; ɵinj?: Declared };

/** The routes a module registers, its imported routing modules included. */
function routesOf(module: ModuleLike, seen = new Set<unknown>()): Routes {
  const type = module?.ngModule ?? module;
  if (!type || (seen.has(type) && !module.ngModule)) { return []; }
  seen.add(type);
  const provided = ([...(module.providers ?? []), ...(type.ɵinj?.providers ?? [])].flat(Infinity) as { provide?: unknown; useValue?: Routes }[])
    .flatMap((p) => (p?.provide === ROUTES ? p.useValue ?? [] : []));
  return [...provided, ...((type.ɵinj?.imports ?? []).flat(Infinity) as ModuleLike[]).flatMap((m) => routesOf(m, seen))];
}

/** Every path the app answers, `:id` and the like left as they are; the catch-alls answer none. */
async function pathsOf(routes: Routes, base = ''): Promise<string[]> {
  const found: string[] = [];
  for (const route of routes) {
    if (route.path === '**') { continue; }
    const path = [base, route.path].filter(Boolean).join('/');
    if (route.component || route.loadComponent || route.redirectTo !== undefined) { found.push(path); }
    found.push(...await pathsOf(route.children ?? [], path));
    if (route.loadChildren) {
      const loaded = await route.loadChildren();
      found.push(...await pathsOf(Array.isArray(loaded) ? loaded as Routes : routesOf(loaded as ModuleLike), path));
    }
  }
  return [...new Set(found)];
}

describe('_redirects: the pages of the app', () => {
  let paths: string[];

  beforeAll(async () => {
    const script: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['config:defaults:ordpool'];
    const env = Object.fromEntries([...script.matchAll(/([A-Z_0-9]+)=('[^']*'|\S+)/g)].map(([, key, value]) => {
      const text = value.replace(/^'|'$/g, '');
      return [key, text === 'true' ? true : text === 'false' ? false : text];
    }));
    (window as unknown as { __env: object }).__env = env;
    const { AppRoutingModule } = await import('@app/app-routing.module');
    paths = await pathsOf(routesOf(AppRoutingModule as ModuleLike));
  }, 180_000);

  it('the routes were read, the nested ones too', () => {
    expect(paths).toEqual(expect.arrayContaining(['', 'tx/:id', 'block/:id', 'cat21-mint', 'inscribe', 'graphs/mining/block-fees', 'docs/faq', 'clock/:mode/:index']));
  });

  it('every page is answered: by the start page, or by a redirect of its own', () => {
    const missing = paths.filter((p) => p !== '').filter((p) => {
      const url = `/${p.replace(/:[^/]+/g, 'x')}`;
      return !ruleFor(rules, url);
    });
    expect(missing).toEqual([]);
  });

  it('names each first segment of the routes once alone and once with everything below, and no other', () => {
    const redirected = (url: string): boolean => (ruleFor(rules, url) as Rule | undefined)?.status === 301;
    const segments = [...new Set(paths.map((p) => p.split('/')[0]).filter(Boolean))];
    const expected = segments.flatMap((s) => [`/${s}`, `/${s}/*`]).filter((from) => !redirected(from.replace('*', 'x')));
    expect(pages.map((r) => r.from).sort()).toEqual(expected.sort());
    expect(new Set(pages.map((r) => r.to))).toEqual(new Set(['/']));
  });

  it('the redirects to our servers come first, unchanged', () => {
    expect(rules.slice(0, rules.length - pages.length).map((r) => `${r.from} ${r.to} ${r.status}`)).toEqual([
      '/content/* https://api.ordpool.space/content/:splat 301',
      '/preview/* https://api.ordpool.space/preview/:splat 301',
      '/stamp-content/* https://api.ordpool.space/stamp-content/:splat 301',
      '/atomical-content/* https://api.ordpool.space/atomical-content/:splat 301',
      '/api/v1/* https://api.ordpool.space/api/v1/:splat 301',
      '/api/* https://api.ordpool.space/api/:splat 301',
      '/r/* https://ord.ordpool.space/r/:splat 301',
      '/blockheight https://ord.ordpool.space/blockheight 301',
      '/blockhash https://ord.ordpool.space/blockhash 301',
      '/blockhash/* https://ord.ordpool.space/blockhash/:splat 301',
      '/blocktime https://ord.ordpool.space/blocktime 301',
    ]);
  });

  it('stays well below the 100 rules with a wildcard that Cloudflare Pages reads', () => {
    expect(rules.filter((r) => r.from.includes('*')).length).toBeLessThanOrEqual(60);
  });

  it.each(['/9999.abcdef0123456789.js', '/main.abcdef0123456789.js', '/styles.abcdef0123456789.css', '/assets/x.css', '/resources/x.json', '/resources/x.png', '/x'])(
    '%s has no rule, so a missing file is a 404', (url) => {
      expect(ruleFor(rules, url)).toBeUndefined();
    });
});

describe('the deployed artifact', () => {
  const OLD = '0'.repeat(16);
  const MID = '1'.repeat(16);
  const NEW = '2'.repeat(16);
  let dir: string;

  const write = (build: string, files: Record<string, string>): string => {
    for (const [name, text] of Object.entries(files)) {
      const file = join(dir, build, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return join(dir, build);
  };
  const build = (name: string, hash: string, more: Record<string, string> = {}): string => write(name, {
    'index.html': name, 'resources/config.js': name, 'robots.txt': name, [`main.${hash}.js`]: name, [`assets/theme.${hash}.css`]: name, 'assets/theme.css': name,
    'common.aaaaaaaaaaaaaaaa.js': 'the same in every build', ...more,
  });
  const shipped = { '404.html': readFileSync(join(root, 'src', '404.html'), 'utf8'), '_redirects': redirects };

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'artifact-')); });
  afterEach(() => { rmSync(dir, { recursive: true }); });

  it('carries the hashed files of the build before it, and those of no earlier one', () => {
    const [old, mid, now] = [build('old', OLD), build('mid', MID), build('now', NEW)];
    // The first artifact has no list of its own files yet.
    expect(keepPrevious(mid, old)).toEqual([`assets/theme.${OLD}.css`, `main.${OLD}.js`]);
    expect(keepPrevious(now, mid)).toEqual([`assets/theme.${MID}.css`, `main.${MID}.js`]);
    expect(readdirSync(now).sort()).toEqual(['assets', 'build-files.txt', 'common.aaaaaaaaaaaaaaaa.js', 'index.html', `main.${MID}.js`, `main.${NEW}.js`, 'resources', 'robots.txt']);
    expect(readFileSync(join(now, `main.${MID}.js`), 'utf8')).toBe('mid');
  });

  it('never takes a file with a fixed name from the build before it', () => {
    const now = build('now', NEW);
    keepPrevious(now, build('old', OLD, { 'only-there.js': 'old', 'resources/only-there.json': 'old', [`resources/picture.${OLD}.png`]: 'old' }));
    for (const name of ['index.html', 'resources/config.js', 'robots.txt', 'assets/theme.css']) {
      expect(readFileSync(join(now, name), 'utf8')).toBe('now');
    }
    for (const name of ['only-there.js', 'resources/only-there.json', `resources/picture.${OLD}.png`]) {
      expect(existsSync(join(now, name))).toBe(false);
    }
  });

  it('without a build before it, carries only its own files and names them for the next one', () => {
    const now = build('now', NEW);
    expect(keepPrevious(now, write('empty', { '.git/HEAD': 'x' }))).toEqual([]);
    expect(readFileSync(join(now, 'build-files.txt'), 'utf8')).toBe(`assets/theme.${NEW}.css\ncommon.aaaaaaaaaaaaaaaa.js\nmain.${NEW}.js\n`);
  });

  it('a build without a hashed file is refused', () => {
    expect(() => keepPrevious(write('broken', { 'index.html': 'x' }), build('old', OLD))).toThrow('no hashed file');
  });

  it('passes the check with the shipped 404 page and rules', () => {
    expect(problemsOf(build('now', NEW, shipped))).toEqual([]);
  });

  it('fails the check without a 404 page, with the app as 404 page, and when a page rule hides a script', () => {
    expect(problemsOf(build('a', NEW, { '_redirects': redirects }))).toEqual([expect.stringContaining('404.html is missing')]);
    expect(problemsOf(build('b', NEW, { ...shipped, '404.html': '<app-root></app-root><script src="main.js"></script>' }))).toEqual(['404.html carries a script or the app']);
    expect(problemsOf(build('c', NEW, { ...shipped, [`block/x.${NEW}.js`]: '' }))).toEqual([`the rule "/block/*" hides the file block/x.${NEW}.js`]);
  });

  it('the build workflow ships both steps before the deploy, and the deploy tool writes no 404 page of its own', () => {
    const workflow = readFileSync(join(root, '..', '.github', 'workflows', 'build-frontend.yml'), 'utf8');
    const order = ['ordpool-artifact.js keep-previous dist/mempool/browser', 'ordpool-artifact.js check dist/mempool/browser', 'npx angular-cli-ghpages@', '--no-notfound'].map((s) => workflow.indexOf(s));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(workflow).toContain('DROP_PREVIOUS_BUILD: ${{ vars.DROP_PREVIOUS_BUILD }}');
    const angular = readFileSync(join(root, 'angular.json'), 'utf8');
    expect(angular.split('"src/404.html"')).toHaveLength(angular.split('"src/_redirects"').length);
  });
});
