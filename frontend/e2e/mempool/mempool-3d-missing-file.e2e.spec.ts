import { test, expect } from '@playwright/test';

/**
 * Real:   the 3D view of a block in a real browser, the bundler's loader under its import()s
 * Faked:  the transactions, and a 404 for the file with the cubes' parts, as the edge gives it for a new file right after a deploy
 * Proves: the view asks for a missing file again and appears; a file that stays away is reported as an error and asked for six times in all
 */
type Win = { __mempool3d?: { layout: object | null } };
const PARTS_FILE = /cube-world-parts_ts\.js$/;
const NOT_THERE = { status: 404, contentType: 'text/html; charset=utf-8', headers: { 'cache-control': 'no-store' }, body: '<!doctype html><title>404</title>' };
const TXS = Array.from({ length: 40 }, (_, i) => ({ txid: (i + 1).toString(16).padStart(8, '0').repeat(8), fee: 1_000 + i, vsize: 200 + i, value: 0, rate: 5, flags: '0' }));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: TXS })};`);
});

test('404, 404, then the file: the 3D view appears', async ({ page }) => {
  let requests = 0;
  await page.route(PARTS_FILE, (r) => ++requests <= 2 ? r.fulfill(NOT_THERE) : r.continue());
  await page.goto('/e2e/mempool-3d');
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  await expect(page.getByTestId('mempool-3d').locator('canvas').first()).toBeVisible();
  expect(requests).toBe(3);
});

test('a file that stays away is reported', async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); } });
  await page.route(PARTS_FILE, (r) => { requests++; return r.fulfill(NOT_THERE); });
  await page.goto('/e2e/mempool-3d');
  for (let n = 1; n <= 5; n++) {
    await expect.poll(() => requests).toBe(n);
    await page.clock.runFor(2 ** (n - 1) * 1_000);
  }
  await expect.poll(() => errors.some((e) => e.includes('mempool 3D view failed to start') && e.includes('ChunkLoadError'))).toBe(true);
  await page.clock.runFor(600_000);
  expect(requests).toBe(6);
});
