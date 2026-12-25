import { test, expect, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { visit } from './form-harness';

/**
 * No ordpool page overflows a phone. The explorer is floored at 360 px wide
 * (body and <main> in styles-ordpool-overrides1.scss); below that a visitor on
 * a 360 px phone would scroll sideways. Each page here is measured at 360 and
 * 390 px: the document is never wider than the window (scrollWidth is the right
 * metric, not clientWidth, which a desktop scrollbar shrinks by its own width).
 *
 * The block page carries the longest strings a block can: a 28-letter rune name
 * with a spacer between every two letters and 64-hex txids (fixture captured
 * from api.ordpool.space for block 981332 on 2026-12-23), so a long value is
 * the worst case the width check meets.
 */

const BLOCK = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'block-981332.json'), 'utf8'));
const LONGEST_RUNE = 'BCGDENLQRQWDSLRUGSNLBTMFIJAV'.split('').join('\u2022');

/** Horizontal overflow in CSS px: > 0 means the page scrolls sideways. */
async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function stubBlock(page: Page): Promise<void> {
  const stats = BLOCK.extras.ordpoolStats;
  // The long rune name renders as an app-runestone-id-to-link from the rune
  // activity (resolved to its spaced name via the /rune/ route below), so those
  // fields have to carry the rune, not only runeEtchAttempts.
  const block = { ...BLOCK, extras: { ...BLOCK.extras, ordpoolStats: { ...stats,
    runes: { ...stats.runes, mostActiveMint: '840000:3', mostActiveNonUncommonMint: '840000:3', runeMintActivity: [['840000:3', 12_345]],
      runeEtchAttempts: [{ txId: 'ab'.repeat(32), runeId: '840000:3', runeName: LONGEST_RUNE, symbol: '\u29c9' }] } } } };
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/(v1\/)?block\//, (r) => r.fulfill(json(/\/block\/[0-9a-f]{64}$/.test(r.request().url()) ? block : [])));
  await page.route(/^https:\/\/ord\.ordpool\.space\/rune\//, (r) => r.fulfill(json({ entry: { etching: 'ab'.repeat(32), spaced_rune: LONGEST_RUNE, symbol: '\u29c9' }, id: '840000:3', mintable: false, parent: null })));
}

// Pages reachable and fully rendered against the form harness. The block page
// gets its block fixture; the rest need only the harness the visit() sets up.
const PAGES: Array<{ name: string; path: string; ready: (page: Page) => Promise<unknown> }> = [
  { name: 'block-layout', path: '/block-layout', ready: (p) => p.getByRole('heading').first().waitFor() },
  { name: 'inscribe', path: '/inscribe', ready: (p) => p.getByTestId('page-title').waitFor() },
  { name: 'cat21-mint', path: '/cat21-mint', ready: (p) => p.locator('app-cat21-mint').waitFor() },
  { name: 'block', path: `/block/${BLOCK.id}`, ready: async (p) => {
    // Expand the runes section and prove the longest rune name is really in the
    // DOM, so the width check actually measures the longest string, not an empty
    // table it never rendered.
    const toggle = p.getByTestId('ordpool-section-toggle-runes');
    if (await toggle.getAttribute('aria-expanded') !== 'true') { await toggle.click(); }
    await expect(p.locator('app-runestone-id-to-link', { hasText: LONGEST_RUNE }).first()).toBeVisible();
  } },
];

for (const width of [390, 360]) {
  for (const { name, path: route, ready } of PAGES) {
    test(`${name} does not overflow a ${width} px page`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await visit(page, '/about', { wallet: false });
      if (name === 'block') { await stubBlock(page); }
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await ready(page); // the page must be provably loaded, or the width check means nothing
      expect(await overflow(page), `${name} is no wider than ${width} px`).toBeLessThanOrEqual(0);
      await testInfo.attach(`${name}-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    });
  }
}

test('at 360 px the Connect button and the menu are reachable and open without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await visit(page, '/block-layout', { wallet: false });

  const menu = page.getByRole('button', { name: 'Toggle navigation' });
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.getByRole('link', { name: /Inscribe a file/ }).first()).toBeVisible();
  expect(await overflow(page), 'the open menu does not widen the page').toBeLessThanOrEqual(0);

  const connect = page.getByRole('button', { name: 'Connect a wallet' });
  await expect(connect).toBeVisible();
  await connect.click();
  await expect(page.getByTestId('wallet-connect-cat21wallet').or(page.locator('ngb-modal-window'))).toBeVisible();
  expect(await overflow(page), 'the open connect dialog does not widen the page').toBeLessThanOrEqual(0);
});

test('counter-check: the old 375 px floor overflows a 360 px page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await visit(page, '/block-layout', { wallet: false });
  expect(await overflow(page)).toBeLessThanOrEqual(0); // the 360 floor fits

  // Force the floor back to the old 375 px: the page must scroll sideways again,
  // which is exactly what lowering the floor to 360 fixes.
  await page.evaluate(() => {
    document.body.style.minWidth = '375px';
    const main = document.querySelector('main') as HTMLElement | null;
    if (main) { main.style.setProperty('min-width', '375px', 'important'); }
  });
  expect(await overflow(page), 'the old 375 floor overflows at 360').toBeGreaterThan(0);
});
