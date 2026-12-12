import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * The configuration ordpool.space is built with (Build Frontend runs
 * `npm run config:defaults:ordpool`, then `npm run build`) keeps everything
 * that points at mempool.space switched off: the accelerator button and its
 * links to mempool.space/accelerator, and the website URL used in links and
 * meta tags (HQ CLAUDE.md, "No mainnet dependency on mempool.space").
 */
const root = join(__dirname, '..', '..');
const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
const workflow = readFileSync(join(root, '..', '.github', 'workflows', 'build-frontend.yml'), 'utf8');

/** The KEY=value pairs `update-config.js` receives, quotes removed. */
function settings(script: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of script.matchAll(/([A-Z_]+)=('[^']*'|"[^"]*"|\S+)/g)) {
    out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

describe('the deploy build configuration', () => {
  it('is the one the frontend build workflow runs', () => {
    expect(workflow).toMatch(/run: npm run config:defaults:ordpool/);
  });

  it('keeps the accelerator off and the website on ordpool.space', () => {
    const s = settings(scripts['config:defaults:ordpool']);
    expect(s.MEMPOOL_WEBSITE_URL).toBe('https://ordpool.space');
    expect(s.ACCELERATOR_BUTTON).toBe('false');
    expect(s.ACCELERATOR ?? 'false').toBe('false');
  });

  it('sets nothing to a mempool.space address', () => {
    expect(scripts['config:defaults:ordpool']).not.toMatch(/mempool\.space/);
  });
});
