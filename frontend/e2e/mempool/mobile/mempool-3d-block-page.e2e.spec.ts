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
/** The block after the next one: none of its transactions is in `TXS`. */
const TXS_AFTER = TXS.map((t) => ({ ...t, txid: `f${t.txid.slice(1)}` }));
const FULL_TX = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-mint-sssss.json'), 'utf8'));
const TOGGLE = 'mempool3d-fullscreen-toggle';

type Where = 'block page' | 'next block page';

/**
 * Opens the page; on the next block's, the returned function changes the block as the backend's websocket does.
 * `mined` are the blocks the websocket reports, the newest first: where the arrow keys lead from the next block.
 */
async function open(page: Page, where: Where, mined: object[] = []): Promise<(delta: object) => void> {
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
        const index = JSON.parse(String(m))['track-mempool-block'];
        if (index !== 0 && index !== 1) return;
        ws.send(JSON.stringify({ 'projected-block-transactions': { index, sequence: 1,
          blockTransactions: (index === 0 ? TXS : TXS_AFTER).map((t) => [t.txid, t.fee, t.vsize, t.value, t.rate, t.flags, t.time]) } }));
      });
      const block = { blockSize: 1_000_000, blockVSize: 800_000, nTx: TXS.length, medianFee: 5, totalFees: 279_800, feeRange: [1, 2, 3, 5, 7, 8, 9] };
      ws.send(JSON.stringify({ loadingIndicators: {}, 'mempool-blocks': [block, block], ...(mined.length ? { blocks: mined } : {}) }));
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
      const before = await page.evaluate(() => { scrollTo({ top: 0, behavior: 'instant' }); return scrollY; });
      await page.evaluate(() => scrollBy({ top: 300, behavior: 'instant' }));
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

/** From the next block's page to the one after it, as the router does it: the page stays, its block changes. */
async function toTheBlockAfter(page: Page): Promise<void> {
  await page.evaluate(() => { history.pushState(null, '', '/mempool-block/1'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.locator('h1')).toHaveText('Mempool block 2');
}

test('next block page: the walk goes on in another block, and tells of its cubes only', async ({ page }) => {
  await open(page, 'next block page');
  await page.getByTestId('mempool3d-walk-toggle').tap();
  await tapACube(page);
  const panel = page.getByTestId('walk-panel');
  const gone = await panel.getAttribute('data-txid') as string;
  await toTheBlockAfter(page);
  await expect(page.locator(`[data-testid="walk-panel"][data-txid="${gone}"]`)).toHaveCount(0);
  await tapACube(page);
  expect(TXS_AFTER.map((t) => t.txid)).toContain(await panel.getAttribute('data-txid'));
  await expect(page.getByTestId('mempool3d-walk-toggle')).toHaveText('Back to the view');
});

/** In the overview: taps the stage until a cube's tooltip is pinned, and returns its transaction. */
async function pinACube(page: Page): Promise<string> {
  const link = page.locator('[data-testid="cube-stage"] .block-overview-tooltip:visible a[href*="/tx/"]');
  await expect(async () => {
    const stage = await page.getByTestId('mempool3d-host').boundingBox();
    if (!stage) throw new Error('no stage');
    for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.5], [0.6, 0.5], [0.5, 0.6]]) {
      await page.touchscreen.tap(stage.x + stage.width * fx, stage.y + stage.height * fy);
      if (await link.count()) return;
    }
    expect(await link.count()).toBe(1);
  }).toPass();
  return (await link.getAttribute('href') as string).slice(-64);
}

for (const way of ['the transaction leaves the block', 'the reader goes to another block'] as const) {
  test(`next block page: ${way}: the pinned tooltip goes, and one tap shows a cube of the block that is there`, async ({ page }) => {
    const change = await open(page, 'next block page');
    const tooltip = page.locator('[data-testid="cube-stage"] .block-overview-tooltip:visible');
    const gone = await pinACube(page);
    expect(TXS.map((t) => t.txid)).toContain(gone);
    if (way === 'the transaction leaves the block') {
      change({ added: [['ab'.repeat(32), 900, 2000, 100_000, 9, 0, 0]], removed: [gone], changed: [] });
    } else {
      await toTheBlockAfter(page);
    }
    await expect(tooltip).toHaveCount(0);
    // The changed block stands and its cubes rest, then a single tap is enough: nothing is pinned any more.
    const arrived = way === 'the transaction leaves the block' ? 'ab'.repeat(32) : TXS_AFTER[0].txid;
    await page.waitForFunction((txid) => {
      const field = (window as unknown as { __mempool3d: { moving: boolean; target(txid: string): unknown } }).__mempool3d;
      return field.target(txid) !== null && !field.moving;
    }, arrived, { polling: 100 });
    // Another block's page starts at its top, the field below the screen.
    await page.getByTestId(TOGGLE).scrollIntoViewIfNeeded();
    const stage = await page.getByTestId('mempool3d-host').boundingBox();
    if (!stage) throw new Error('no stage');
    await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await expect(tooltip).toHaveCount(1);
    const now = (await tooltip.locator('a[href*="/tx/"]').getAttribute('href') as string).slice(-64);
    expect(now).not.toBe(gone);
    if (way === 'the reader goes to another block') expect(TXS_AFTER.map((t) => t.txid)).toContain(now);
  });
}

for (const where of ['block page', 'next block page'] as const) {
  test(`${where}: scrolling on takes a pinned tooltip away, a small nudge does not, and a tap brings the next`, async ({ page }) => {
    await open(page, where);
    // The whole field on the screen, with room to scroll on.
    await page.getByTestId('mempool3d-host').evaluate((el) => scrollBy({ top: el.getBoundingClientRect().top - 100, behavior: 'instant' }));
    const tooltip = page.locator('[data-testid="cube-stage"] .block-overview-tooltip:visible');
    await pinACube(page);
    const scroll = async (by: number) => {
      const moved = await page.evaluate((top) => { const before = scrollY; scrollBy({ top, behavior: 'instant' }); return scrollY - before; }, by);
      // Two frames: the scroll event and what follows from it are through.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      return moved;
    };
    expect(await scroll(20)).toBe(20);
    await expect(tooltip).toHaveCount(1);
    expect(await scroll(130)).toBeGreaterThan(60);
    await expect(tooltip).toHaveCount(0);
    await scroll(-150);
    await expect(tooltip).toHaveCount(0);
    await pinACube(page);
    await expect(tooltip).toHaveCount(1);
  });
}

for (const where of ['block page', 'next block page'] as const) {
  test(`${where}: in the walk the arrow keys turn the view and stay on the block, outside it they open the block beside it`, async ({ page }) => {
    await open(page, where, [BLOCK]);
    const here = new URL(page.url()).pathname;
    const pages = await page.evaluate(() => history.length);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await page.waitForFunction(() => (window as unknown as { __mempool3d?: { state: string } }).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    // Held until the view has turned, so the key did reach the walk. Left, then right.
    for (const [key, sign] of [['ArrowLeft', 1], ['ArrowRight', -1]] as const) {
      const from = await page.evaluate(() => (window as unknown as { __mempool3d: { camRot: number[] } }).__mempool3d.camRot[1]);
      await page.keyboard.down(key);
      await page.waitForFunction(({ from, sign }) => {
        const field = (window as unknown as { __mempool3d?: { camRot: number[] } }).__mempool3d;
        return !!field && sign * (field.camRot[1] - from) > 0.1;
      }, { from, sign }, { polling: 'raf' });
      await page.keyboard.up(key);
      expect(new URL(page.url()).pathname, key).toBe(here);
    }
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await expect(page.getByTestId('mempool3d-walk-toggle')).toHaveText('Walk');
    expect(await page.evaluate(() => history.length), 'a page opened during the walk').toBe(pages);
    // The block mined after this one, and from the next block the newest mined one.
    await page.keyboard.press(where === 'block page' ? 'ArrowLeft' : 'ArrowRight');
    await expect(page).toHaveURL(`/block/${where === 'block page' ? BLOCK.height + 1 : BLOCK.id}`);
  });
}

for (const where of ['block page', 'next block page'] as const) {
  test(`${where}: an arrow key pressed while the camera flies into the walk stays on the block`, async ({ page }) => {
    await open(page, where, [BLOCK]);
    const here = new URL(page.url()).pathname;
    const pages = await page.evaluate(() => history.length);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    // Pressed inside the page, in the very frame that sees the flight: a key sent from outside could arrive after it.
    await page.waitForFunction(() => {
      if ((window as unknown as { __mempool3d?: { state: string } }).__mempool3d?.state !== 'fly-in') return false;
      for (const code of ['ArrowLeft', 'ArrowRight']) {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: code, code, bubbles: true, cancelable: true }));
      }
      return true;
    }, undefined, { polling: 'raf' });
    await page.waitForFunction(() => (window as unknown as { __mempool3d?: { state: string } }).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    expect(new URL(page.url()).pathname).toBe(here);
    expect(await page.evaluate(() => history.length), 'a page opened during the flight').toBe(pages);
  });
}

for (const where of ['block page', 'next block page'] as const) {
  test(`${where}: the walk's button waits until there is a walk to start`, async ({ page }) => {
    let held = 0;
    let release = (): void => undefined;
    const loaded = new Promise<void>((resolve) => { release = resolve; });
    // The scene's own chunk stays away, as on a slow connection.
    await page.route(/cube-world-parts[^/]*\.js$/, async (r) => {
      held++;
      await loaded;
      await r.continue();
    });
    // Not awaited yet: the page's load event waits for the chunk too.
    const opened = open(page, where);
    const walk = page.getByTestId('mempool3d-walk-toggle');
    await expect.poll(() => held, 'the scene was asked for').toBe(1);
    await expect(walk).toHaveText('Walk');
    await expect(walk).toBeDisabled();
    release();
    await opened;
    await expect(walk).toBeEnabled();
    await walk.tap();
    await expect(walk).toHaveText('Back to the view');
    await page.waitForFunction(() => (window as unknown as { __mempool3d?: { state: string } }).__mempool3d?.state === 'walk', undefined, { polling: 100 });
  });
}
