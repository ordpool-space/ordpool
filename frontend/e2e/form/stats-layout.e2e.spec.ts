import { test, expect, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { visit } from './form-harness';

/**
 * /ordpool-stats fits every width: no sideways page scroll, every chart-type
 * tab and every period button inside the viewport, the y-axis labels drawn
 * inside the chart, and the footer's version row inside the page.
 *
 * The statistics and indexer-progress answers are captured responses of
 * api.ordpool.space on 2026-12-03 (`mints/all/day`, 1 450 daily rows from
 * block 767430, and `health/indexer-progress`), answered in the browser.
 */

const FIXTURES = path.join(__dirname, 'fixtures');
const STATS = fs.readFileSync(path.join(FIXTURES, 'stats-mints-all-day.json'), 'utf8');
const PROGRESS = fs.readFileSync(path.join(FIXTURES, 'indexer-progress.json'), 'utf8');

const WIDTHS = [1280, 390, 360, 320] as const;
const TOLERANCE = 0.5;

async function openStats(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/ordpool\/statistics\//, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: STATS }));
  await page.route(/\/api\/v1\/health\/indexer-progress$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: PROGRESS }));
  await visit(page, '/ordpool-stats/mints/all/day', { wallet: false });
  await expect(page.locator('.btn-group-toggle a', { hasText: 'ALL' })).toHaveClass(/active/);
  await expect(page.locator('.chart canvas').first()).toBeVisible();
}

/**
 * Pixels drawn in the chart canvas's leftmost `px` CSS pixels, below the
 * legend. The grid keeps a margin there, so anything drawn in it is a y-axis
 * label pushed out of the chart. Polled until two reads agree, so the
 * chart's entry animation has settled.
 */
async function pixelsInLeftEdge(page: Page, px: number): Promise<number> {
  const read = () => page.locator('.chart canvas').first().evaluate((c: HTMLCanvasElement, cssPx) => {
    const ctx = c.getContext('2d');
    if (!ctx) { return -1; }
    const scale = c.width / c.getBoundingClientRect().width;
    const w = Math.max(1, Math.floor(cssPx * scale));
    const top = Math.floor(c.height * 0.25);
    const data = ctx.getImageData(0, top, w, Math.floor(c.height * 0.7)).data;
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) { if (data[i] > 0) { drawn++; } }
    return drawn;
  }, px);
  let last = await read();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    const now = await read();
    if (now === last) { return now; }
    last = now;
  }
  return last;
}

for (const width of WIDTHS) {
  test.describe(`ordpool stats at ${width} px`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width, height: 900 }); });

    test('fits the width: no side scroll, tabs, periods, y labels and footer inside', async ({ page }) => {
      await openStats(page);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'the page does not scroll sideways').toBe(0);

      for (const selector of ['.menu > a', '.btn-group-toggle a', 'footer .row.version']) {
        const boxes = await page.locator(selector).evaluateAll((els) => els.map((e) => {
          const r = e.getBoundingClientRect();
          return { text: (e.textContent ?? '').trim().slice(0, 20), left: r.left, right: r.right };
        }));
        expect(boxes.length, `${selector} is on the page`).toBeGreaterThan(0);
        for (const b of boxes) {
          expect(b.left, `${selector} "${b.text}" starts inside the page`).toBeGreaterThanOrEqual(-TOLERANCE);
          expect(b.right, `${selector} "${b.text}" ends inside the page (${b.right} > ${width})`).toBeLessThanOrEqual(width + TOLERANCE);
        }
      }
      // Every period, ALL and 4Y included, is offered.
      await expect(page.locator('.btn-group-toggle a')).toHaveText(['1H', '24H', '1W', '1M', '3M', '6M', '1Y', '2Y', '3Y', '4Y', 'All']);
      // From 390 px up the periods stand on one line; they wrap only where
      // that line does not fit.
      if (width >= 390) {
        const tops = await page.locator('.btn-group-toggle a').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
        expect(new Set(tops).size, `the periods stand on one line (${tops.join(',')})`).toBe(1);
      }

      expect(await pixelsInLeftEdge(page, 4), 'no y-axis label drawn into the chart\'s left margin').toBe(0);
    });
  });
}
