import { expect, Page, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { visit } from '../../form/form-harness';

/**
 * The cube field as the site's pages show it: a mined block's page and the next
 * block's. What the page puts around the field (header, footer, tooltip,
 * scrolling) behaves too, on the page and in fullscreen, by the browser's
 * fullscreen and pinned by hand, as on an iPhone. Every check runs on both pages.
 */

const BLOCK = JSON.parse(fs.readFileSync(path.join(__dirname, '../../form/fixtures/block-981332.json'), 'utf8'));
const TXS = Array.from({ length: 400 }, (_, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), fee: 500 + i, vsize: 2000, value: 100_000, rate: 1 + (i % 9), flags: 0, time: 0 }));
const FULL_TX = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-mint-sssss.json'), 'utf8'));
const TOGGLE = 'mempool3d-fullscreen-toggle';

type Where = 'block page' | 'next block page';

/** Opens the page; on the next block's, the returned function changes the block as the backend's websocket does. */
async function open(page: Page, where: Where): Promise<(delta: object) => void> {
  let change = (_: object): void => { throw new Error('a mined block does not change'); };
  await visit(page, '/about', { wallet: false });
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/tx\/[0-9a-f]{64}$/, (r) => r.fulfill(json(FULL_TX)));
  if (where === 'block page') {
    await page.route(/\/api\/(v1\/)?block\//, (r) => {
      const url = r.request().url();
      return r.fulfill(json(/\/block\/[0-9a-f]{64}$/.test(url) ? BLOCK : /\/summary$/.test(url) ? TXS : []));
    });
  } else {
    await page.routeWebSocket('**/api/v1/ws', (ws) => {
      let sequence = 1;
      change = (delta) => ws.send(JSON.stringify({ 'projected-block-transactions': { index: 0, sequence: ++sequence, delta } }));
      ws.onMessage((m) => {
        if (JSON.parse(String(m))['track-mempool-block'] !== 0) return;
        ws.send(JSON.stringify({ 'projected-block-transactions': { index: 0, sequence: 1,
          blockTransactions: TXS.map((t) => [t.txid, t.fee, t.vsize, t.value, t.rate, t.flags, t.time]) } }));
      });
      ws.send(JSON.stringify({ loadingIndicators: {}, 'mempool-blocks': [
        { blockSize: 1_000_000, blockVSize: 800_000, nTx: TXS.length, medianFee: 5, totalFees: 279_800, feeRange: [1, 2, 3, 5, 7, 8, 9] }] }));
    });
  }
  await page.goto(where === 'block page' ? `/block/${BLOCK.id}` : '/mempool-block/0');
  await expect(page.getByTestId(TOGGLE)).toBeVisible();
  await page.getByTestId(TOGGLE).scrollIntoViewIfNeeded();
  return (delta) => change(delta);
}

/** Taps over the upper half of the stage until one hits a cube and the walk's tooltip shows. */
async function tapACube(page: Page): Promise<void> {
  await expect(async () => {
    const stage = await page.getByTestId('mempool3d-host').boundingBox();
    if (!stage) throw new Error('no stage');
    for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      for (const fy of [0.45, 0.4, 0.35]) {
        await page.touchscreen.tap(stage.x + stage.width * fx, stage.y + stage.height * fy);
        if (await page.getByTestId('walk-panel').count()) return;
      }
    }
    expect(await page.getByTestId('walk-panel').count()).toBe(1);
  }).toPass();
}

/** What a reader sees and can do: the element at the screen's corners belongs to the field, and the page scrolls. */
const look = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('[data-testid="cube-stage"]') as HTMLElement;
  const at = (x: number, y: number) => !!document.elementFromPoint(x, y)?.closest('[data-testid="cube-stage"]');
  const field = (document.querySelector('app-mempool-3d') as HTMLElement).getBoundingClientRect();
  return {
    browser: document.fullscreenElement === box,
    covers: [at(2, 2), at(innerWidth - 3, 2), at(2, innerHeight - 3), at(innerWidth - 3, innerHeight - 3)].every(Boolean),
    size: Math.round(field.width) === innerWidth && Math.round(field.height) === innerHeight,
    scrolls: getComputedStyle(document.body).overflowY !== 'hidden',
  };
});
const ON_PAGE = { browser: false, covers: false, size: false, scrolls: true };

for (const where of ['block page', 'next block page'] as const) for (const api of [true, false]) {
  test.describe(`${where}, ${api ? 'by the browser' : 'pinned by hand'}`, () => {
    const FULL = { browser: api, covers: true, size: true, scrolls: api };
    test.beforeEach(async ({ page }) => {
      if (!api) await page.addInitScript(() => { delete (Element.prototype as unknown as Record<string, unknown>).requestFullscreen; });
      await open(page, where);
    });

    test('back on the page, nothing of it lies over the walk\'s tooltip, wherever the reader scrolls', async ({ page }) => {
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      await page.getByTestId(TOGGLE).tap();
      await expect.poll(() => look(page)).toEqual(ON_PAGE);
      await tapACube(page);
      const panel = page.getByTestId('walk-panel');
      await expect(panel).toContainText('Fee rate');
      // The tooltip hangs over the page below the stage: every point of it on the screen is its own.
      const covering = () => panel.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const over = new Set<string>();
        let points = 0;
        for (let y = Math.max(b.top, 80) + 3; y < Math.min(b.bottom, innerHeight) - 3; y += 5) {
          for (let x = b.left + 4; x < b.right - 4; x += 9) {
            points++;
            const top = document.elementFromPoint(x, y);
            if (!top || !el.contains(top)) over.add(top ? `${top.tagName} ${top.className}` : 'nothing');
          }
        }
        return { points: points > 100, over: [...over] };
      });
      for (const y of [0, 150, 300]) {
        await page.evaluate((by) => scrollBy({ top: by, behavior: 'instant' }), y);
        expect(await covering()).toEqual({ points: true, over: [] });
      }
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
      const tooltip = page.locator('[data-testid="cube-stage"] .block-overview-tooltip');
      await expect(tooltip).toBeVisible();
      const inside = await tooltip.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { inBox: !!el.closest('[data-testid="cube-stage"]'), onScreen: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight };
      });
      expect(inside).toEqual({ inBox: true, onScreen: true });
    });

    test('"Open transaction" leaves a page that scrolls and no fullscreen', async ({ page }) => {
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => look(page)).toEqual(FULL);
      await tapACube(page);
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
        classes: document.querySelectorAll('.fills-screen, .pinned').length,
        scrolls: getComputedStyle(document.body).overflowY !== 'hidden',
      }))).toEqual({ browser: false, classes: 0, scrolls: true });
      expect(uncaught).toEqual([]);
    });
  });
}

for (const where of ['block page', 'next block page'] as const) {
  test(`${where}: a browser that refuses fullscreen: the walk pins the stage by hand, without an uncaught error`, async ({ page }) => {
    const uncaught: string[] = [];
    page.on('pageerror', (e) => uncaught.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('refused')); });
    await open(page, where);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await expect.poll(() => look(page)).toEqual({ browser: false, covers: true, size: true, scrolls: false });
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await expect.poll(() => look(page)).toEqual(ON_PAGE);
    expect(uncaught).toEqual([]);
  });
}

test('next block page: a transaction that leaves the block takes its tooltip along, and the walk goes on', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', (e) => uncaught.push(e.message));
  const change = await open(page, 'next block page');
  await page.getByTestId('mempool3d-walk-toggle').tap();
  await tapACube(page);
  const panel = page.getByTestId('walk-panel');
  const gone = await panel.getAttribute('data-txid') as string;
  const next = 'ab'.repeat(32);
  change({ added: [[next, 900, 2000, 100_000, 9, 0, 0]], removed: [gone], changed: [] });
  // The place is free or another cube's now; the one that left is told of nowhere.
  await expect(page.locator(`[data-testid="walk-panel"][data-txid="${gone}"]`)).toHaveCount(0);
  await tapACube(page);
  await expect(panel).not.toHaveAttribute('data-txid', gone);
  await expect(page.getByTestId('mempool3d-walk-toggle')).toHaveText('Back to the view');
  expect(uncaught).toEqual([]);
});
