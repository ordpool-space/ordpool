/**
 * @test-kind e2e
 * Real:   the Angular app on `ng serve -c ordpool-e2e` (no proxy, nothing leaves localhost), the bitmap-3d renderer, three.js OrbitControls, nipplejs, headless Chromium (Pixel 7 emulation); touches are real touch sequences sent through CDP Input.dispatchTouchEvent, taps through Playwright's touchscreen
 * Faked:  the bitmap sizes (window.__bitmap3dFixture from e2e/bitmap/fixtures/bitmap-800000.json); the page going to the background, which headless Chromium never does on its own, stood in for through document.visibilityState; pointer-lock requests are counted, never granted
 * Proves: one finger orbits and two fingers pinch-zoom the iso view; in the walk the left stick walks, the right stick looks, both work at once, the jump button jumps on touch and on a mouse press, a key hides the sticks and a touch (not a mouse click) brings them back, a cancelled touch (told to nipplejs or not) and a trip to the background leave no stick stuck, a tap never asks for the pointer lock, and the camera aspect follows the stage's shape
 */
import { Page, test } from '@playwright/test';

import { loadBitmapFixture, mountFixture, tick, waitForState } from '../_shared/bitmap-3d-debug';
import {
  canvasBox,
  centreOf,
  countPointerLockRequests,
  debug,
  enterPfp,
  expect,
  lockRequests,
  orbitDistance,
  settle,
  splitByYaw,
  Touch,
  waitForSticks,
} from '../_shared/bitmap-3d-input';

const fixture = loadBitmapFixture();

const LEFT = 'app-bitmap-3d-renderer .touch-joy-zone-left';
const RIGHT = 'app-bitmap-3d-renderer .touch-joy-zone-right';
const JUMP = 'app-bitmap-3d-renderer .touch-jump';

/** Stick travel in CSS px: past nipplejs's threshold, inside its 120 px stick. */
const STICK_PX = 50;

/**
 * The harness stage is a 600 px square, wider than the Pixel 7's 412 px
 * viewport, which would leave the right stick and the jump button partly
 * off screen where no finger can reach them. Fit it to the viewport, as the
 * viewer's own stage does on a phone.
 */
const fitStage = (page: Page) =>
  page.addStyleTag({ content: '.e2e-host { width: 100% !important; height: auto !important; }' });

const pfpReady = async (page: Page) => {
  await enterPfp(page);
  await waitForSticks(page);
  await settle(page);
};

test.describe('bitmap-3d input: touch', () => {
  test.beforeEach(async ({ page }) => {
    await countPointerLockRequests(page);
    await mountFixture(page, fixture.sizes);
    await fitStage(page);
    await waitForState(page, 'orbit');
  });

  test('one finger turns the orbit camera around the scene', async ({ page }) => {
    const box = await canvasBox(page);
    const touch = await Touch.open(page);
    const before = await debug(page);
    await touch.drag([{ id: 1, from: [box.x + box.width / 2, box.y + box.height / 2], to: [box.x + box.width / 2 + 120, box.y + box.height / 2] }]);
    await touch.end();
    const after = await debug(page);

    const moved = Math.hypot(...[0, 1, 2].map(i => after.camPos[i] - before.camPos[i]));
    expect(moved, 'the swipe did not move the camera').toBeGreaterThan(0.01 * orbitDistance(before));
    expect(orbitDistance(after)).toBeCloseTo(orbitDistance(before), 3);
  });

  test('two fingers pinch the orbit camera in and out', async ({ page }) => {
    const box = await canvasBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const touch = await Touch.open(page);
    const start = orbitDistance(await debug(page));

    await touch.drag([
      { id: 1, from: [cx - 30, cy], to: [cx - 130, cy] },
      { id: 2, from: [cx + 30, cy], to: [cx + 130, cy] },
    ]);
    await touch.end();
    const spread = orbitDistance(await debug(page));
    expect(spread, 'spreading two fingers did not zoom in').toBeLessThan(start);

    await touch.drag([
      { id: 1, from: [cx - 130, cy], to: [cx - 30, cy] },
      { id: 2, from: [cx + 130, cy], to: [cx + 30, cy] },
    ]);
    await touch.end();
    expect(orbitDistance(await debug(page)), 'pinching two fingers did not zoom out').toBeGreaterThan(spread);
  });

  test('the left stick walks the player the way it is pushed, and stops on release', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, LEFT);
    const touch = await Touch.open(page);
    const before = await debug(page);

    await touch.drag([{ id: 1, from: [x, y], to: [x, y - STICK_PX] }]);
    expect((await debug(page)).joy.fwd, 'pushing up reports no forward deflection').toBeGreaterThan(0);
    await tick(page, 30);
    const walked = splitByYaw(before.pos, (await debug(page)).pos, before.camRot[1]);
    expect(walked.forward, 'the player did not walk forward').toBeGreaterThan(Math.abs(walked.right));

    await touch.end();
    expect((await debug(page)).joy).toEqual({ fwd: 0, right: 0 });
  });

  test('the right stick turns the camera the way it is pushed', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, RIGHT);
    const touch = await Touch.open(page);
    const yaw = (await debug(page)).camRot[1];

    // Push right: look.x positive, which turns the camera right (yaw down).
    await touch.drag([{ id: 1, from: [x, y], to: [x + STICK_PX, y] }]);
    expect((await debug(page)).look.x).toBeGreaterThan(0);
    await page.waitForFunction(
      start => ((window as unknown as { __bitmap3d?: { camRot: number[] } }).__bitmap3d?.camRot[1] ?? start) < start - 0.1,
      yaw,
      { polling: 'raf' },
    );

    await touch.end();
    expect((await debug(page)).look).toEqual({ x: 0, y: 0 });
  });

  test('both sticks work at the same time', async ({ page }) => {
    await pfpReady(page);
    const [lx, ly] = await centreOf(page, LEFT);
    const [rx, ry] = await centreOf(page, RIGHT);
    const touch = await Touch.open(page);

    await touch.drag([
      { id: 1, from: [lx, ly], to: [lx, ly - STICK_PX] },
      { id: 2, from: [rx, ry], to: [rx, ry - STICK_PX] },
    ]);
    const d = await debug(page);
    await touch.end();

    expect(d.joy.fwd, 'left stick under a two-finger hold').toBeGreaterThan(0);
    expect(d.look.y, 'right stick under a two-finger hold').toBeGreaterThan(0);
  });

  test('the jump button jumps on the touch itself', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, JUMP);
    const touch = await Touch.open(page);

    // touchstart alone: the compatibility mouse events a browser derives
    // from a tap only follow the touchend, so this is the touch path only.
    await touch.send('touchStart', [{ id: 1, x, y }]);
    await tick(page, 2);
    expect((await debug(page)).playerState).toBe('jumping');
    await touch.end();
  });

  test('a real tap on the jump button jumps', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, JUMP);
    await page.touchscreen.tap(x, y);
    await tick(page, 2);
    expect((await debug(page)).playerState).toBe('jumping');
  });

  test('a mouse press on the jump button jumps', async ({ page }) => {
    // A phone with a mouse attached, or a touch laptop, sees the same button.
    await pfpReady(page);
    const [x, y] = await centreOf(page, JUMP);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await tick(page, 2);
    await page.mouse.up();
    expect((await debug(page)).playerState).toBe('jumping');
  });

  test('a key hides the sticks, a mouse click leaves them hidden, a touch brings them back', async ({ page }) => {
    await pfpReady(page);
    expect((await debug(page)).touchOn).toBe(true);
    const box = await canvasBox(page);
    // The upper half of the canvas: above both stick zones.
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 4 };

    await page.keyboard.press('KeyW');
    await expect.poll(async () => (await debug(page)).touchOn).toBe(false);
    await expect(page.locator(JUMP)).toBeHidden();

    // A mouse is no reason to bring the sticks back (some Android browsers
    // report touch as mouse, so only touch and pen ever show them).
    await page.mouse.click(at.x, at.y);
    expect((await debug(page)).touchOn).toBe(false);

    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await debug(page)).touchOn).toBe(true);
    await expect(page.locator(JUMP)).toBeVisible();
  });

  test('a tap on the canvas never asks for the pointer lock while the sticks show', async ({ page }) => {
    await pfpReady(page);
    const box = await canvasBox(page);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 4);
    await tick(page, 1);
    expect(await lockRequests(page)).toBe(0);
  });

  test('a cancelled touch leaves no stick deflected, and the stick works again', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, LEFT);
    const touch = await Touch.open(page);

    await touch.drag([{ id: 1, from: [x, y], to: [x, y - STICK_PX] }]);
    expect((await debug(page)).joy.fwd).toBeGreaterThan(0);
    // A system gesture, a call or an alert takes the touch away without a
    // touchend. Chromium sends pointercancel (nipplejs's 'end') and touchcancel
    // (the renderer's own handler) together; either one alone zeroes the
    // stick, and the next test takes the handler on its own.
    await touch.send('touchCancel', []);
    await expect.poll(async () => (await debug(page)).joy).toEqual({ fwd: 0, right: 0 });

    await waitForSticks(page);
    await touch.drag([{ id: 2, from: [x, y], to: [x + STICK_PX, y] }]);
    expect((await debug(page)).joy.right, 'the stick is dead after the cancel').toBeGreaterThan(0);
    await touch.end();
  });

  test('a touchcancel the stick never saw still zeroes it and rebuilds it', async ({ page }) => {
    // The case the renderer's own touchcancel handler exists for: the
    // system takes the touch and nipplejs is not told (no pointercancel), so
    // its knob would stay where the finger left it. Here the finger is still
    // down from nipplejs's point of view, and only the touchcancel arrives.
    await pfpReady(page);
    const [x, y] = await centreOf(page, LEFT);
    const touch = await Touch.open(page);
    await touch.drag([{ id: 1, from: [x, y], to: [x, y - STICK_PX] }]);
    expect((await debug(page)).joy.fwd).toBeGreaterThan(0);
    const oldUi = await page.locator(LEFT).evaluate(el => {
      (window as unknown as { __oldStick?: Element | null }).__oldStick = el.firstElementChild;
      return !!el.firstElementChild;
    });
    expect(oldUi).toBe(true);

    await page.evaluate(() => document.dispatchEvent(new Event('touchcancel', { bubbles: true })));

    expect((await debug(page)).joy, 'the stick stayed deflected').toEqual({ fwd: 0, right: 0 });
    // Rebuilt: a new stick in the zone, not the one that held the old state.
    await page.waitForFunction(() => {
      const el = document.querySelector('app-bitmap-3d-renderer .touch-joy-zone-left');
      const old = (window as unknown as { __oldStick?: Element | null }).__oldStick;
      return !!el?.firstElementChild && el.firstElementChild !== old && !el.contains(old ?? null);
    }, undefined, { polling: 100 });
    await touch.end();

    await touch.drag([{ id: 2, from: [x, y], to: [x + STICK_PX, y] }]);
    expect((await debug(page)).joy.right, 'the rebuilt stick does not answer').toBeGreaterThan(0);
    await touch.end();
  });

  test('going to the background drops the sticks, and coming back brings them back working', async ({ page }) => {
    await pfpReady(page);
    const [x, y] = await centreOf(page, LEFT);
    const touch = await Touch.open(page);
    await touch.drag([{ id: 1, from: [x, y], to: [x, y - STICK_PX] }]);
    expect((await debug(page)).joy.fwd).toBeGreaterThan(0);

    const setVisibility = (state: 'hidden' | 'visible') =>
      page.evaluate(s => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);

    await setVisibility('hidden');
    expect((await debug(page)).joy, 'a stick held into the background stays deflected').toEqual({ fwd: 0, right: 0 });
    await expect.poll(() => page.locator(LEFT).evaluate(el => el.childElementCount)).toBe(0);
    await touch.send('touchCancel', []);

    await setVisibility('visible');
    await waitForSticks(page);
    await touch.drag([{ id: 2, from: [x, y], to: [x, y - STICK_PX] }]);
    expect((await debug(page)).joy.fwd, 'the stick is dead after coming back').toBeGreaterThan(0);
    await touch.end();
  });

  test('the camera aspect follows the stage when it changes shape', async ({ page }) => {
    // Turning a phone to landscape, or fullscreen on a wide screen. Asserted
    // here rather than on the desktop project: there the SSAA pass of the
    // refined still frame sets camera.aspect itself (setViewOffset), which
    // would hide a resize path that stopped doing it.
    expect((await debug(page)).aspect).toBeCloseTo(1, 3);
    await page.locator('app-bitmap-3d-renderer').evaluate(el => {
      (el as HTMLElement).style.aspectRatio = '2 / 1';
    });
    const box = await page.locator('app-bitmap-3d-renderer').boundingBox();
    if (!box) { throw new Error('the renderer has no bounding box'); }
    expect(box.width / box.height).toBeCloseTo(2, 1);
    await expect.poll(async () => (await debug(page)).aspect).toBeCloseTo(box.width / box.height, 3);
  });
});
