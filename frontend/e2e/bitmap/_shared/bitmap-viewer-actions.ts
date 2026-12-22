import { expect, Page, test } from '@playwright/test';

import { loadBitmapFixture, waitForState } from './bitmap-3d-debug';
import { countPointerLockRequests } from './bitmap-3d-input';
import { mountViewer } from './bitmap-toolbar';

/**
 * What each toolbar button of the bitmap viewer DOES, pressed the way a
 * reader presses it: the 2D/3D toggle both ways, the walk toggle in and out,
 * the fullscreen toggle (the browser's own, and the hand-made one for a
 * browser without the Fullscreen API on a div, left with Escape), and the
 * retry after the bitmap endpoint failed.
 *
 * The bitmap endpoint is stubbed (mountViewer), so nothing leaves the page.
 */

const HEIGHT = 500_000;

const viewToggle = (page: Page) => page.getByTestId('bitmap-view-toggle');
const walkToggle = (page: Page) => page.getByTestId('bitmap-walk-toggle');
const fullscreenToggle = (page: Page) => page.getByTestId('bitmap-fullscreen-toggle');
const stage = (page: Page) => page.getByTestId('bitmap-stage');
const renderer = (page: Page) => page.locator('app-bitmap-viewer app-bitmap-3d-renderer');

/**
 * The harness keeps a fixed 600 px box for its own renderer above the
 * viewer. On the Pixel 7's 412 px viewport that makes the page wider than
 * the screen, the mobile viewport zooms out to fit it, and a tap lands
 * beside the button it was aimed at. Fit the box to the viewport so a tap
 * goes where a reader's finger would.
 */
const fitPage = (page: Page) =>
  page.addStyleTag({ content: '.e2e-host { width: 100% !important; height: auto !important; }' });

const mount = async (page: Page) => {
  await mountViewer(page);
  await fitPage(page);
};

export const bitmapViewerActionsSuite = (label: 'desktop' | 'mobile'): void => {
  test.describe(`bitmap viewer toolbar actions (${label})`, () => {
    test.beforeEach(async ({ page }) => {
      await countPointerLockRequests(page);
    });

    test('the view toggle opens the 3D scene and takes it away again', async ({ page }) => {
      await mount(page);
      await expect(page.getByTestId('bitmap-svg').locator('svg')).toBeVisible();

      await viewToggle(page).click();
      await waitForState(page, 'orbit');
      await expect(viewToggle(page)).toHaveAttribute('aria-label', 'Switch to 2D view');
      await expect(page.getByTestId('bitmap-svg')).toHaveCount(0);

      await viewToggle(page).click();
      await expect(renderer(page)).toHaveCount(0);
      await expect(page.getByTestId('bitmap-svg').locator('svg')).toBeVisible();
      await expect(viewToggle(page)).toHaveAttribute('aria-label', 'Switch to 3D view');
    });

    test('the walk toggle starts the walk and ends it back in the orbit', async ({ page }) => {
      await mount(page);
      await viewToggle(page).click();
      await waitForState(page, 'orbit');

      await walkToggle(page).click();
      await waitForState(page, 'pfp');
      await expect(walkToggle(page)).toHaveAttribute('aria-label', 'Exit walk mode');

      await walkToggle(page).click();
      await waitForState(page, 'orbit');
      await expect(walkToggle(page)).toHaveAttribute('aria-label', 'Enter walk mode');
      await expect(renderer(page)).toHaveCount(1);
    });

    if (label === 'mobile') {
      test('the walk on a touch screen takes the stage fullscreen', async ({ page }) => {
        await mount(page);
        await viewToggle(page).click();
        await waitForState(page, 'orbit');

        await walkToggle(page).click();

        await expect(stage(page)).toHaveClass(/is-fullscreen/);
        expect(await page.evaluate(() =>
          document.fullscreenElement?.getAttribute('data-testid') ?? null)).toBe('bitmap-stage');
      });
    }

    test('the fullscreen toggle takes the stage fullscreen and back', async ({ page }) => {
      await mount(page);

      await fullscreenToggle(page).click();
      await expect(stage(page)).toHaveClass(/is-fullscreen/);
      await expect(fullscreenToggle(page)).toHaveAttribute('aria-label', 'Exit fullscreen');
      expect(await page.evaluate(() =>
        document.fullscreenElement?.getAttribute('data-testid') ?? null)).toBe('bitmap-stage');

      await fullscreenToggle(page).click();
      await expect(stage(page)).not.toHaveClass(/is-fullscreen/);
      await expect(fullscreenToggle(page)).toHaveAttribute('aria-label', 'Enter fullscreen');
      expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
    });

    test('leaving fullscreen through the browser updates the toolbar', async ({ page }) => {
      // Escape leaves fullscreen in the browser's own UI, which an automated
      // page has no key for; exitFullscreen ends it the same way and fires
      // the same fullscreenchange.
      await mount(page);
      await fullscreenToggle(page).click();
      await expect(stage(page)).toHaveClass(/is-fullscreen/);

      await page.evaluate(() => document.exitFullscreen());

      await expect(stage(page)).not.toHaveClass(/is-fullscreen/);
      await expect(fullscreenToggle(page)).toHaveAttribute('aria-label', 'Enter fullscreen');
    });

    test('without the Fullscreen API on a div, the stage fills the viewport itself and Escape ends it', async ({ page }) => {
      // Safari on the iPhone offers requestFullscreen on video elements only.
      await page.addInitScript(() => {
        delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      });
      await mount(page);

      await fullscreenToggle(page).click();
      await expect(stage(page)).toHaveClass(/is-pseudo-fullscreen/);
      await expect(fullscreenToggle(page)).toHaveAttribute('aria-label', 'Exit fullscreen');
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
      const viewport = page.viewportSize();
      const box = await stage(page).boundingBox();
      expect(box && viewport && Math.round(box.width) === viewport.width && Math.round(box.height) === viewport.height,
        `stage ${JSON.stringify(box)} does not fill the viewport ${JSON.stringify(viewport)}`).toBe(true);

      await page.keyboard.press('Escape');
      await expect(stage(page)).not.toHaveClass(/is-pseudo-fullscreen/);
      await expect(fullscreenToggle(page)).toHaveAttribute('aria-label', 'Enter fullscreen');
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
    });

    test('after the bitmap failed to load, Try again loads it', async ({ page }) => {
      const body = JSON.stringify(loadBitmapFixture(HEIGHT));
      let up = false;
      await page.route(`**/api/v1/ordpool/bitmap/${HEIGHT}`, route => up
        ? route.fulfill({ status: 200, contentType: 'application/json', body })
        : route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
      await page.addInitScript(`window.__bitmapViewerHeight = ${HEIGHT};`);
      // The viewer logs the final failure with console.error; collected so
      // the assertion below names it rather than it passing unseen.
      const errors: string[] = [];
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto('/e2e/bitmap-3d');
      await fitPage(page);

      // The service's own retries run first; the button shows once they are spent.
      await expect(page.getByTestId('bitmap-load-failed')).toBeVisible();
      expect(errors.some(e => e.includes(`bitmap data for block ${HEIGHT} could not be loaded`))).toBe(true);

      up = true;
      await page.getByTestId('bitmap-retry').click();
      await expect(page.getByTestId('bitmap-svg').locator('svg')).toBeVisible();
      await expect(page.getByTestId('bitmap-load-failed')).toHaveCount(0);
    });
  });
};
