/**
 * @test-kind e2e
 * Real:   the Angular app on `ng serve -c ordpool-e2e` (no proxy, nothing leaves localhost), the bitmap-3d renderer, three.js, headless Chromium (Desktop Chrome); keys and mouse are real input events sent through Playwright
 * Faked:  the bitmap sizes (window.__bitmap3dFixture from e2e/bitmap/fixtures/bitmap-800000.json); the pointer lock, which the browser grants to an automated page on Linux but not on macOS, so requests are counted and a held lock is stood in for through document.pointerLockElement
 * Proves: in the walk, W/A/S/D move the player along the camera's axes, Shift sprints, Space jumps and a short press hops lower, the arrow keys turn and tilt the camera without scrolling the page, the mouse looks under the pointer lock and only then, and a click on the canvas asks for the lock only while walking
 */
import { test } from '@playwright/test';

import { loadBitmapFixture, mountFixture, tick, waitForState } from '../_shared/bitmap-3d-debug';
import {
  canvasBox,
  countPointerLockRequests,
  debug,
  enterPfp,
  expect,
  lockRequests,
  settle,
  splitByYaw,
  standInPointerLock,
} from '../_shared/bitmap-3d-input';
import { attachScrollLog, makePageTallAndLog } from '../_shared/scroll-log';

const fixture = loadBitmapFixture();

/** MIN_JUMP_VELOCITY in bitmap-3d-renderer.component.ts: the cap a released Space puts on the climb. */
const MIN_JUMP_VELOCITY = 4;

test.describe('bitmap-3d walk input: keyboard and mouse', () => {
  test.beforeEach(async ({ page }) => {
    await countPointerLockRequests(page);
    await mountFixture(page, fixture.sizes);
  });

  test('W, S, A and D move the player forward, back, left and right of where the camera faces', async ({ page }) => {
    await enterPfp(page);
    await settle(page);

    const moved: Record<string, { forward: number; right: number }> = {};
    for (const key of ['KeyW', 'KeyS', 'KeyA', 'KeyD']) {
      const before = await debug(page);
      await page.keyboard.down(key);
      await tick(page, 30);
      await page.keyboard.up(key);
      const after = await debug(page);
      moved[key] = splitByYaw(before.pos, after.pos, before.camRot[1]);
      await settle(page);
    }

    // Each key moves along its own axis, in its own direction, and more
    // along that axis than across it.
    expect(moved['KeyW'].forward, 'W').toBeGreaterThan(Math.abs(moved['KeyW'].right));
    expect(-moved['KeyS'].forward, 'S').toBeGreaterThan(Math.abs(moved['KeyS'].right));
    expect(-moved['KeyA'].right, 'A').toBeGreaterThan(Math.abs(moved['KeyA'].forward));
    expect(moved['KeyD'].right, 'D').toBeGreaterThan(Math.abs(moved['KeyD'].forward));
  });

  test('Shift held with W sprints and widens the field of view', async ({ page }) => {
    await enterPfp(page);
    await settle(page);

    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    // The renderer's own frames carry the sprint (see the sprint test in
    // bitmap-3d.e2e.spec.ts); taken in one frame, before the first cube
    // ahead of the spawn stops the run.
    const sprint = await page.waitForFunction(() => {
      const d = (window as unknown as { __bitmap3d?: { playerState: string; fovTarget: number } }).__bitmap3d;
      return d?.playerState === 'running' ? { fovTarget: d.fovTarget } : false;
    }, undefined, { polling: 'raf' });
    await page.keyboard.up('KeyW');
    await page.keyboard.up('ShiftLeft');

    // FOV_SPRINT in the renderer.
    expect((await sprint.jsonValue() as { fovTarget: number }).fovTarget).toBe(90);
  });

  test('Space jumps, and letting go early cuts the climb', async ({ page }) => {
    await enterPfp(page);
    await settle(page);

    await page.keyboard.down('Space');
    await tick(page, 3);
    const held = await debug(page);
    expect(held.playerState).toBe('jumping');
    expect(held.vel[1], 'climb while Space is held').toBeGreaterThan(MIN_JUMP_VELOCITY);

    await page.keyboard.up('Space');
    expect((await debug(page)).vel[1], 'climb after Space is released').toBeLessThanOrEqual(MIN_JUMP_VELOCITY);
  });

  test('the arrow keys turn and tilt the camera, and do not scroll the page', async ({ page }) => {
    await enterPfp(page);
    // Something to scroll, so a key that leaks its default action shows.
    await page.evaluate(() => { document.body.style.minHeight = '5000px'; window.scrollTo(0, 0); });

    /** Hold a key on the renderer's own frames until the angle has moved past `by` in the given direction. */
    const holdUntil = async (key: string, axis: 0 | 1, sign: 1 | -1) => {
      const start = (await debug(page)).camRot[axis];
      await page.keyboard.down(key);
      await page.waitForFunction(
        ({ axis, sign, start }) => {
          const r = (window as unknown as { __bitmap3d?: { camRot: number[] } }).__bitmap3d?.camRot;
          return !!r && sign * (r[axis] - start) > 0.1;
        },
        { axis, sign, start },
        { polling: 'raf' },
      );
      await page.keyboard.up(key);
    };

    // Yaw is camRot[1], pitch camRot[0]. Left turns left (yaw up), up
    // tilts up (pitch up).
    await holdUntil('ArrowLeft', 1, 1);
    await holdUntil('ArrowRight', 1, -1);
    await holdUntil('ArrowUp', 0, 1);
    await holdUntil('ArrowDown', 0, -1);

    expect(await page.evaluate(() => window.scrollY), 'an arrow key scrolled the page').toBe(0);
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => window.scrollY), 'Space scrolled the page').toBe(0);
  });

  test('outside the walk the arrow keys scroll the page as usual', async ({ page }, testInfo) => {
    // The counterpart of the test above: without it, a page that cannot
    // scroll at all would pass there too.
    await makePageTallAndLog(page);
    try {
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    } finally {
      await attachScrollLog(page, testInfo);
    }
  });

  test('the mouse looks around while the pointer is locked, and not otherwise', async ({ page }) => {
    await enterPfp(page);
    const box = await canvasBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);

    // No lock: moving the mouse leaves the camera where it is.
    const unlocked = (await debug(page)).camRot;
    await page.mouse.move(cx + 100, cy + 60, { steps: 5 });
    expect((await debug(page)).camRot).toEqual(unlocked);

    await standInPointerLock(page);
    const before = (await debug(page)).camRot;
    // Right turns right (yaw down), down tilts down (pitch down).
    await page.mouse.move(cx, cy + 60, { steps: 5 });
    await page.mouse.move(cx - 100, cy, { steps: 5 });
    await page.mouse.move(cx, cy, { steps: 5 });
    const mid = (await debug(page)).camRot;
    await page.mouse.move(cx + 100, cy + 60, { steps: 5 });
    const after = (await debug(page)).camRot;

    expect(mid[0] === before[0] && mid[1] === before[1], 'locked mouse moves turned nothing').toBe(false);
    expect(after[1], 'moving right turns right').toBeLessThan(mid[1]);
    expect(after[0], 'moving down tilts down').toBeLessThan(mid[0]);
  });

  test('a click on the canvas asks for the pointer lock while walking, not while orbiting', async ({ page }) => {
    const box = await canvasBox(page);
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 4 };

    await waitForState(page, 'orbit');
    await page.mouse.click(at.x, at.y);
    expect(await lockRequests(page), 'orbit click asked for the lock').toBe(0);

    await enterPfp(page);
    // The walk asks once on entry (resilience suite); the click is the second.
    expect(await lockRequests(page)).toBe(1);
    await page.mouse.click(at.x, at.y);
    expect(await lockRequests(page)).toBe(2);
  });

  test('releasing a key stops the walk it drove', async ({ page }) => {
    // keyup clears the key the renderer holds; a lost keyup would walk on.
    // S walks back from the spawn, away from the cubes, so nothing but the
    // release can bring the player to rest (W ends against the first cube,
    // which stops a held key just as well).
    await enterPfp(page);
    await settle(page);
    await page.keyboard.down('KeyS');
    await tick(page, 10);
    await page.keyboard.up('KeyS');
    // settle() waits for the player to stand still, which a held key never does.
    await settle(page);
    const rested = (await debug(page)).pos;
    await tick(page, 30);
    const later = (await debug(page)).pos;
    // Float residue of the damping, not a walk: a held key covers whole units.
    expect(Math.hypot(later[0] - rested[0], later[2] - rested[2])).toBeLessThan(1e-6);
  });
});
