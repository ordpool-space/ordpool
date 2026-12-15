/**
 * @test-kind e2e
 * Real:   the Angular app on `ng serve -c ordpool-e2e` (no proxy, nothing leaves localhost), the bitmap-3d renderer, three.js OrbitControls, headless Chromium (Desktop Chrome); drags and wheel turns are real mouse input sent through Playwright
 * Faked:  the bitmap sizes (window.__bitmap3dFixture from e2e/bitmap/fixtures/bitmap-800000.json)
 * Proves: in the orbit view a left drag turns the camera around the scene at a fixed distance and never below the ground, the wheel zooms out and in, a right drag pans, and the walk ignores orbit drags
 */
import { test } from '@playwright/test';

import { loadBitmapFixture, mountFixture, waitForState } from '../_shared/bitmap-3d-debug';
import { canvasBox, countPointerLockRequests, debug, enterPfp, expect, orbitDistance } from '../_shared/bitmap-3d-input';

const fixture = loadBitmapFixture();

test.describe('bitmap-3d orbit input: mouse', () => {
  test.beforeEach(async ({ page }) => {
    await countPointerLockRequests(page);
    await mountFixture(page, fixture.sizes);
    await waitForState(page, 'orbit');
  });

  const centre = async (page: import('@playwright/test').Page) => {
    const box = await canvasBox(page);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  test('a left drag turns the camera around the scene at the same distance', async ({ page }) => {
    const c = await centre(page);
    const before = await debug(page);

    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 150, c.y, { steps: 10 });
    await page.mouse.up();
    const after = await debug(page);

    const moved = Math.hypot(
      after.camPos[0] - before.camPos[0],
      after.camPos[1] - before.camPos[1],
      after.camPos[2] - before.camPos[2],
    );
    expect(moved, 'the drag did not move the camera').toBeGreaterThan(0.01 * orbitDistance(before));
    expect(orbitDistance(after)).toBeCloseTo(orbitDistance(before), 3);
    expect(after.orbitTarget).toEqual(before.orbitTarget);
  });

  test('dragging towards the horizon stops the camera above the ground', async ({ page }) => {
    // maxPolarAngle sits just above the horizon, so the scene is never seen from below.
    // An upward drag tips the camera down towards the horizon; this one is
    // long enough to go well past it without the cap.
    const c = await centre(page);
    const before = await debug(page);
    await page.mouse.move(c.x, c.y + 280);
    await page.mouse.down();
    await page.mouse.move(c.x, c.y - 280, { steps: 20 });
    await page.mouse.up();
    const d = await debug(page);
    expect(d.camPos[1] - d.orbitTarget[1], 'the drag did not tip the camera towards the horizon')
      .toBeLessThan(before.camPos[1] - before.orbitTarget[1]);
    expect(d.camPos[1], 'camera dipped below the orbit target').toBeGreaterThan(d.orbitTarget[1]);
  });

  test('the wheel zooms out and back in', async ({ page }) => {
    const c = await centre(page);
    await page.mouse.move(c.x, c.y);
    const start = orbitDistance(await debug(page));

    await page.mouse.wheel(0, 400);
    await expect.poll(async () => orbitDistance(await debug(page)), 'wheel down did not zoom out')
      .toBeGreaterThan(start);
    const out = orbitDistance(await debug(page));

    await page.mouse.wheel(0, -800);
    await expect.poll(async () => orbitDistance(await debug(page)), 'wheel up did not zoom in')
      .toBeLessThan(out);
  });

  test('a right drag pans the scene, camera and target together', async ({ page }) => {
    const c = await centre(page);
    const before = await debug(page);
    await page.mouse.move(c.x, c.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(c.x + 120, c.y + 40, { steps: 10 });
    await page.mouse.up({ button: 'right' });
    const after = await debug(page);

    const shift = [0, 1, 2].map(i => after.orbitTarget[i] - before.orbitTarget[i]);
    expect(Math.hypot(...shift), 'the target did not move').toBeGreaterThan(0.01 * orbitDistance(before));
    // A pan translates both by the same offset, so the distance holds.
    expect(orbitDistance(after)).toBeCloseTo(orbitDistance(before), 3);
  });

  test('in the walk an orbit drag moves nothing', async ({ page }) => {
    await enterPfp(page);
    const c = await centre(page);
    const before = await debug(page);
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 150, c.y + 50, { steps: 10 });
    await page.mouse.up();
    await page.mouse.wheel(0, 400);
    const after = await debug(page);
    expect(after.orbitTarget).toEqual(before.orbitTarget);
    expect(after.camRot).toEqual(before.camRot);
  });
});
