import { expect, Page, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { visit } from '../../form/form-harness';

/**
 * The block page's cube field in fullscreen: what the page puts around the
 * field (header, tooltip, scrolling) behaves too, by the browser's fullscreen
 * and pinned by hand, as on an iPhone.
 */

const BLOCK = JSON.parse(fs.readFileSync(path.join(__dirname, '../../form/fixtures/block-981332.json'), 'utf8'));
const TXS = Array.from({ length: 400 }, (_, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), fee: 500 + i, vsize: 2000, value: 100_000, rate: 1 + (i % 9), flags: 0, time: 0 }));
const TOGGLE = 'mempool3d-fullscreen-toggle';

async function openBlock(page: Page): Promise<void> {
  await visit(page, '/about', { wallet: false });
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/(v1\/)?block\//, (r) => {
    const url = r.request().url();
    return r.fulfill(json(/\/block\/[0-9a-f]{64}$/.test(url) ? BLOCK : /\/summary$/.test(url) ? TXS : []));
  });
  await page.goto(`/block/${BLOCK.id}`);
  await expect(page.getByTestId(TOGGLE)).toBeVisible();
  await page.getByTestId(TOGGLE).scrollIntoViewIfNeeded();
}

/** What a reader sees and can do: the element at the screen's corners belongs to the field, and the page scrolls. */
const look = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.block-overview-graph') as HTMLElement;
  const at = (x: number, y: number) => !!document.elementFromPoint(x, y)?.closest('.block-overview-graph');
  const field = (document.querySelector('app-mempool-3d') as HTMLElement).getBoundingClientRect();
  return {
    browser: document.fullscreenElement === box,
    covers: [at(2, 2), at(innerWidth - 3, 2), at(2, innerHeight - 3), at(innerWidth - 3, innerHeight - 3)].every(Boolean),
    size: Math.round(field.width) === innerWidth && Math.round(field.height) === innerHeight,
    scrolls: getComputedStyle(document.body).overflowY !== 'hidden',
  };
});
const ON_PAGE = { browser: false, covers: false, size: false, scrolls: true };

for (const api of [true, false]) {
  test.describe(api ? 'by the browser' : 'pinned by hand', () => {
    const FULL = { browser: api, covers: true, size: true, scrolls: api };
    test.beforeEach(async ({ page }) => {
      if (!api) await page.addInitScript(() => { delete (Element.prototype as unknown as Record<string, unknown>).requestFullscreen; });
      await openBlock(page);
    });

    test('the field covers the whole screen, the header too, upright and lying, and the walk gives the page back', async ({ page }) => {
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      // Turning the phone: Playwright's own resize refuses a window in fullscreen.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([844, 390]);
      await expect.poll(() => look(page)).toEqual(FULL);
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => look(page)).toEqual(ON_PAGE);
      const before = await page.evaluate(() => { scrollTo(0, 0); return scrollY; });
      await page.evaluate(() => scrollBy(0, 300));
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(before);
    });

    test('the cube under the pointer shows its tooltip in fullscreen', async ({ page }) => {
      await page.getByTestId(TOGGLE).tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      const { x, y } = await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 }));
      await page.mouse.move(x, y);
      await page.mouse.move(x + 3, y + 3);
      const tooltip = page.locator('app-block-overview-tooltip .block-overview-tooltip');
      await expect(tooltip).toBeVisible();
      const inside = await tooltip.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { inBox: !!el.closest('.block-overview-graph'), onScreen: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight };
      });
      expect(inside).toEqual({ inBox: true, onScreen: true });
    });

    test('"Open transaction" leaves a page that scrolls and no fullscreen', async ({ page }) => {
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      const stage = await page.getByTestId('mempool3d-host').boundingBox();
      if (!stage) throw new Error('no stage');
      // Taps over the upper half until one hits a cube.
      await expect(async () => {
        for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
          for (const fy of [0.45, 0.4, 0.35]) {
            await page.touchscreen.tap(stage.x + stage.width * fx, stage.y + stage.height * fy);
            if (await page.getByTestId('walk-panel').count()) return;
          }
        }
        expect(await page.getByTestId('walk-panel').count()).toBe(1);
      }).toPass();
      const txid = await page.getByTestId('walk-panel').getAttribute('data-txid');
      await page.getByTestId('walk-panel-open').tap();
      await expect(page).toHaveURL(new RegExp(`/tx/${txid}`));
      expect(await page.evaluate(() => ({ full: document.fullscreenElement === null, scrolls: getComputedStyle(document.body).overflowY !== 'hidden' }))).toEqual({ full: true, scrolls: true });
    });

    test('a lost WebGL context hands the page back: no fullscreen, no class, and it scrolls', async ({ page }) => {
      const uncaught: string[] = [];
      page.on('pageerror', (e) => uncaught.push(e.message));
      await page.getByTestId(TOGGLE).tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      await page.locator('app-mempool-3d .mempool3d-host > canvas').evaluate((canvas) => {
        const ext = ((canvas as HTMLCanvasElement).getContext('webgl2'))?.getExtension('WEBGL_lose_context');
        if (!ext) throw new Error('no WEBGL_lose_context');
        ext.loseContext();
      });
      await expect(page.locator('app-mempool-3d')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => ({
        browser: document.fullscreenElement !== null,
        classes: document.querySelectorAll('.ordpool-fills-screen, .ordpool-pinned').length,
        scrolls: getComputedStyle(document.body).overflowY !== 'hidden',
      }))).toEqual({ browser: false, classes: 0, scrolls: true });
      expect(uncaught).toEqual([]);
    });
  });
}

test('a browser that refuses fullscreen: the walk pins the stage by hand, without an uncaught error', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', (e) => uncaught.push(e.message));
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('refused')); });
  await openBlock(page);
  await page.getByTestId('mempool3d-walk-toggle').tap();
  await expect.poll(() => look(page)).toEqual({ browser: false, covers: true, size: true, scrolls: false });
  await page.getByTestId('mempool3d-walk-toggle').tap();
  await expect.poll(() => look(page)).toEqual(ON_PAGE);
  expect(uncaught).toEqual([]);
});
