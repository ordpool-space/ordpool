import { test, expect, Page } from '@playwright/test';
import { textFile, visit } from './form-harness';

/**
 * Real:   the site on `ng serve -c ordpool-e2e`, the bundler's loader under every import(), the router
 * Faked:  the answer for one lazy file: 404, as the edge gives it for a new file right after a deploy
 * Proves: the file is asked for again and the page appears without a reload; a file that stays away
 *         ends in a notice with "Try again" and not in an empty page; what was entered before stays;
 *         "Try again" opens the page in a tab whose file names are gone for good since a deploy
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
/** A deploy: index.html names a new runtime, which knows the page's file under a new name. The old name stays 404. */
async function deploy(page: Page): Promise<void> {
  const NAMES = '(chunkId) => (chunkId + ".js")';
  await page.route((url) => /^\/(privacy-policy|inscribe)$/.test(url.pathname), async (r) => {
    const answer = await r.fetch();
    const html = await answer.text();
    expect(html).toContain('src="runtime.js"');
    await r.fulfill({ response: answer, body: html.replace('src="runtime.js"', 'src="runtime-new.js"') });
  });
  await page.route('**/runtime-new.js', async (r) => {
    const answer = await r.fetch({ url: r.request().url().replace('runtime-new.js', 'runtime.js') });
    const js = await answer.text();
    expect(js).toContain(NAMES);
    await r.fulfill({ response: answer, body: js.replace(NAMES, '(chunkId) => (chunkId + (/privacy-policy_module_ts$/.test(chunkId) ? "-new.js" : ".js"))') });
  });
  await page.route(/privacy-policy_module_ts-new\.js$/, async (r) => {
    await r.fulfill({ response: await r.fetch({ url: r.request().url().replace('-new.js', '.js') }) });
  });
}
/** The five waits between the six requests. */
async function untilGivenUp(page: Page, seen: { requests: number }): Promise<void> {
  for (let n = 1; n <= 5; n++) {
    await expect.poll(() => seen.requests).toBe(n);
    await page.clock.runFor(2 ** (n - 1) * 1_000);
  }
  await expect(page.getByTestId('missing-page')).toBeInViewport({ ratio: 1 });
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

for (const { width, path } of [{ width: 360, path: '/privacy-policy' }, { width: 1280, path: '/privacy-policy#cookies' }]) {
  test(`a file that is gone for good: a notice, no empty page, and "Try again" opens the page of the new build (${path}, ${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install();
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); } });
    const seen = await missingFile(page, PAGE_FILE, () => true);
    await visit(page, path, { wallet: false });
    await mark(page);
    await untilGivenUp(page, seen);
    const notice = page.getByTestId('missing-page');
    await expect(notice.getByRole('heading')).toHaveText('Could not load this page.');
    expect(errors.some((e) => e.includes('ChunkLoadError')), errors.join('\n')).toBe(true);
    await page.clock.runFor(600_000);
    expect(seen.requests).toBe(6);
    // Nothing is under the notice, so there is nothing to close it for. A reload opens the page that was asked for.
    await expect(page.getByTestId('missing-page-close')).toHaveCount(0);
    const address = page.url();
    expect(address.endsWith(path), address).toBe(true);
    await deploy(page);
    await page.getByTestId('missing-page-retry').click();
    await expect(policy(page)).toBeVisible();
    await expect(page).toHaveURL(address);
    await expect(notice).toHaveCount(0);
    expect(await isSameDocument(page)).toBe(false);
    expect(seen.requests).toBe(6);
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
  await untilGivenUp(page, seen);
  await expect(page).toHaveURL(/\/inscribe$/);
  await expect(cost).toBeVisible();
  await expect(page.getByText('kept.txt').first()).toBeVisible();
  await page.getByTestId('missing-page-close').click();
  await expect(page.getByTestId('missing-page')).toHaveCount(0);
  await expect(page.getByText('kept.txt').first()).toBeVisible();
});

test('a later click in a tab from before a deploy: "Try again" opens the page asked for, "back" the page before', async ({ page }) => {
  await page.clock.install();
  const seen = await missingFile(page, PAGE_FILE, () => true);
  await visit(page, '/inscribe', { wallet: false });
  await page.getByTestId('footer-privacy-policy').click();
  await untilGivenUp(page, seen);
  await deploy(page);
  await page.getByTestId('missing-page-retry').click();
  await expect(policy(page)).toBeVisible();
  await expect(page).toHaveURL(/\/privacy-policy$/);
  await expect(page.getByTestId('missing-page')).toHaveCount(0);
  expect(seen.requests).toBe(6);
  await page.goBack();
  await expect(page).toHaveURL(/\/inscribe$/);
  await expect(page.getByTestId('page-title')).toBeVisible();
});

test('the notice goes away with the next page that opens', async ({ page }) => {
  await page.clock.install();
  const seen = await missingFile(page, PAGE_FILE, () => true);
  await visit(page, '/inscribe', { wallet: false });
  await page.getByTestId('footer-privacy-policy').click();
  await untilGivenUp(page, seen);
  await page.getByTestId('footer-terms-of-service').click();
  await expect(page).toHaveURL(/\/terms-of-service$/);
  await expect(page.getByTestId('missing-page')).toHaveCount(0);
});
