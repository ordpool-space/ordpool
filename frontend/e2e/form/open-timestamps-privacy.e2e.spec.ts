import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/**
 * Real:   /open-timestamps on `ng serve -c ordpool-e2e`
 * Faked:  the two calendar feeds, both empty
 * Proves: the page promises what ordpool.space does and no more: the calendars see our server,
 *         Cloudflare sees the visitor, and no line claims an absence of logs or an anonymity
 */
const LEAD = 'Ordpool is the shield. We carry every request to the calendars for you, so they see our server and not you.';
const BOXES = [
  'Your file never leaves your browser',
  'Your Bitcoin addresses stay private',
  'Calendars only see us',
  'Don\'t trust, verify',
];

for (const width of [360, 390, 1280]) {
  test(`the privacy section says who sees what (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route(/\/api\/v1\/ordpool\/(open-timestamps|ots\/recent)/, (r) => r.fulfill({ json: [] }));
    await visit(page, '/open-timestamps', { wallet: false });
    const section = page.locator('.ots-privacy');
    await expect(section.locator('.lead')).toHaveText(LEAD);
    await expect(section.locator('h5')).toHaveText(BOXES);
    await expect(section).toContainText('The code of ordpool.space is open source.');
    await expect(section).toContainText('records standard CDN metadata (your IP, your country, the request path).');
    await expect(page.locator('.ots-sidenote')).toContainText('OTS commits only the hash, so the contents stay private. For everything');
    const text = (await page.locator('app-open-timestamps').innerText()).replace(/\s+/g, ' ');
    for (const promise of [/VPN/, /no path back/i, /logfile/i, /no IPs/i, /every line/i, /no third party sees/i, /only you can/i]) {
      expect(text, String(promise)).not.toMatch(promise);
    }
    // Every row of boxes is filled: one, two or four beside each other.
    const tops = await section.locator('.col').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    const perRow = [...new Set(tops)].map((top) => tops.filter((t) => t === top).length);
    expect(new Set(perRow).size, JSON.stringify(tops)).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
