import { test, expect, Page } from '@playwright/test';
import { textFile, visit } from './form-harness';

/**
 * Real:   the site on `ng serve -c ordpool-e2e`, the bundler's loader under every import(), the router
 * Faked:  the answer for one lazy file: 404, as the edge gives it for a new file right after a deploy
 * Proves: the file is asked for again and the page appears without a reload; a file that stays away
 *         ends in a notice with "Try again" and not in an empty page; what was entered before stays
 */
const PAGE_FILE = /privacy-policy_module_ts\.js$/;

/** The file is missing while `answers` says so. Every request for it is counted. */
async function missingFile(page: Page, file: RegExp, isMissing: (request: number) => boolean): Promise<{ requests: number }> {
  const seen = { requests: 0 };
  await page.route(file, (r) => isMissing(++seen.requests)
    ? r.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', headers: { 'cache-control': 'no-store' }, body: '<!doctype html><title>404</title>' })
    : r.continue());
  return seen;
}
const policy = (page: Page) => page.getByTestId('privacy-policy').getByRole('heading', { level: 2 });
/** Marks this document, so a reload is noticed. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { sameDocument?: boolean }).sameDocument = true; });
const isSameDocument = (page: Page) => page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument === true);

test('404, 404, then the file: the page appears without a reload', async ({ page }) => {
  const seen = await missingFile(page, PAGE_FILE, (n) => n <= 2);
  await visit(page, '/privacy-policy', { wallet: false });
  await mark(page);
  await expect(policy(page)).toBeVisible();
  expect(seen.requests).toBe(3);
  expect(await isSameDocument(page)).toBe(true);
  await expect(page.getByTestId('missing-page')).toHaveCount(0);
});

for (const width of [360, 1280]) {
  test(`a file that stays away: a notice, no empty page, and "Try again" opens the page (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install();
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); } });
    let isAway = true;
    const seen = await missingFile(page, PAGE_FILE, () => isAway);
    await visit(page, '/privacy-policy', { wallet: false });
    await mark(page);
    for (let n = 1; n <= 5; n++) {
      await expect.poll(() => seen.requests).toBe(n);
      await page.clock.runFor(2 ** (n - 1) * 1_000);
    }
    const notice = page.getByTestId('missing-page');
    await expect(notice.getByRole('heading')).toHaveText('Could not load this page.');
    await expect(notice).toBeInViewport({ ratio: 1 });
    expect(errors.some((e) => e.includes('ChunkLoadError')), errors.join('\n')).toBe(true);
    await page.clock.runFor(600_000);
    expect(seen.requests).toBe(6);
    // Nothing is under the notice, so there is nothing to close it for. A reload opens the page that was asked for.
    await expect(page.getByTestId('missing-page-close')).toHaveCount(0);
    await expect(page).toHaveURL(/\/privacy-policy$/);
    isAway = false;
    await page.getByTestId('missing-page-retry').click();
    await expect(policy(page)).toBeVisible();
    await expect(page).toHaveURL(/\/privacy-policy$/);
    await expect(notice).toHaveCount(0);
    expect(await isSameDocument(page)).toBe(true);
  });
}

test('a later click whose page stays away leaves the form as it was filled in', async ({ page }) => {
  await page.clock.install();
  const seen = await missingFile(page, PAGE_FILE, () => true);
  await visit(page, '/inscribe', { wallet: true });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('kept.txt'));
  const cost = page.getByTestId('inscribe-no-service-fee');
  await expect(cost).toBeVisible();
  await page.getByTestId('footer-privacy-policy').click();
  for (let n = 1; n <= 5; n++) {
    await expect.poll(() => seen.requests).toBe(n);
    await page.clock.runFor(2 ** (n - 1) * 1_000);
  }
  await expect(page.getByTestId('missing-page')).toBeInViewport({ ratio: 1 });
  await expect(page).toHaveURL(/\/inscribe$/);
  await expect(cost).toBeVisible();
  await expect(page.getByText('kept.txt').first()).toBeVisible();
  await page.getByTestId('missing-page-close').click();
  await expect(page.getByTestId('missing-page')).toHaveCount(0);
  await expect(page.getByText('kept.txt').first()).toBeVisible();
});
