import { test, expect, Page } from '@playwright/test';
import { visit } from './form-harness';

/**
 * ordpool.space has one colour scheme. No date and no value kept in the browser
 * loads another one, and every script and stylesheet the page asks for exists.
 */

/** The stylesheets and scripts the page asked for, and those of them that are not there. */
function watchFiles(page: Page): { asked: string[]; missing: string[] } {
  const files = { asked: [] as string[], missing: [] as string[] };
  page.on('request', (r) => {
    if (['stylesheet', 'script'].includes(r.resourceType())) { files.asked.push(new URL(r.url()).pathname); }
  });
  page.on('response', (r) => {
    const type = r.request().resourceType();
    // The dev server answers an unknown path with index.html and a 200.
    const wrongType = !/css|javascript/.test(r.headers()['content-type'] ?? '');
    if (['stylesheet', 'script'].includes(type) && (r.status() >= 400 || (r.status() === 200 && wrongType))) {
      files.missing.push(`${new URL(r.url()).pathname} (${r.status()})`);
    }
  });
  return files;
}

const background = (page: Page): Promise<string> => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

const CASES: [string, string, Record<string, string>][] = [
  ['on an ordinary day', '2027-03-31T12:00:00', {}],
  ['on the first of April', '2027-04-01T12:00:00', {}],
  ['with a light scheme kept in the browser', '2027-03-31T12:00:00', { 'theme-preference': 'nymkappa' }],
  ['with a contrast scheme kept in the browser', '2027-03-31T12:00:00', { 'theme-preference': 'contrast' }],
  ['the day after the first of April, with a scheme kept from before', '2027-04-02T12:00:00', { 'april-theme': 'active', 'april-theme-backup': 'softsimon' }],
];

for (const [name, now, kept] of CASES) {
  test(`${name} the page keeps its colours and asks for no other scheme`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(now));
    await page.addInitScript((entries) => { for (const [k, v] of Object.entries(entries)) { localStorage.setItem(k, v); } }, kept);
    const files = watchFiles(page);

    await visit(page, '/about', { wallet: false });
    // The scheme is chosen when the app starts, so the page has to stand first.
    await expect(page.locator('app-about')).toBeVisible();
    await page.waitForLoadState('networkidle');

    expect(files.asked.filter((f) => /\/(nymkappa|contrast|softsimon|bukele)[^/]*\.css$/.test(f))).toEqual([]);
    expect(files.asked.length).toBeGreaterThan(0);
    expect(files.missing).toEqual([]);
    expect(await background(page)).toBe('rgb(17, 19, 31)');
  });
}
