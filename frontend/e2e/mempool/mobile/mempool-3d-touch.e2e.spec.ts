/**
 * The block's cube field on a phone (Pixel 7 emulation: touch, 412 px wide, 2.625 device pixels).
 *
 * Real:   the component, three.js, the walk and its overlay, nipplejs; touches are real touch
 *         sequences through CDP Input.dispatchTouchEvent, taps through Playwright's touchscreen.
 * Faked:  the transactions (window.__mempool3dFixture, a generated set), and their full form for
 *         the faces (the e2e mount point's stand-in).
 * Proves: a reader with only a touch screen can walk the field: a tap starts the walk, the sticks
 *         appear, the left stick walks forward, the right stick turns the view, the jump button
 *         jumps, a tap leads back to the view; and a phone starts on the low quality tier.
 */
import { CDPSession, expect, Page, test } from '@playwright/test';

interface Tx { txid: string; fee: number; vsize: number; value: number }
interface Hook {
  state: 'orbit' | 'fly-in' | 'walk' | 'fly-out';
  layout: unknown;
  pos: [number, number, number];
  vel: [number, number, number];
  onFloor: boolean;
  joy: { fwd: number; right: number };
  look: { x: number; y: number };
  camRot: [number, number, number];
  quality: { rung: number; look: { pixelRatio: number; refined: boolean; shadows: number }; auto: boolean };
  tick(frames?: number): void;
}
type Win = { __mempool3d?: Hook };

const LEFT = 'app-mempool-3d .touch-joy-zone-left';
const RIGHT = 'app-mempool-3d .touch-joy-zone-right';
const JUMP = 'app-mempool-3d .touch-jump';
/** Stick travel in CSS px: past nipplejs's threshold, inside its 120 px stick. */
const STICK_PX = 50;

const txid = (n: number) => n.toString(16).padStart(8, '0').repeat(8);
function blockSet(count: number): Tx[] {
  return Array.from({ length: count }, (_, i) => {
    const vsize = i % 40 === 0 ? 20_000 : 140 + (i % 7) * 60;
    return { txid: txid(i + 1), fee: Math.round(vsize * (1 + (i % 23) * 2.5)), vsize, value: 10_000 };
  });
}

const debug = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as Win).__mempool3d as Hook;
  return { state: h.state, pos: h.pos, vel: h.vel, onFloor: h.onFloor, joy: h.joy, look: h.look, camRot: h.camRot, quality: h.quality };
});
const tick = (page: Page, frames: number) => page.evaluate((n) => (window as unknown as Win).__mempool3d?.tick(n), frames);

async function centreOf(page: Page, selector: string): Promise<[number, number]> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} has no bounding box`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Raw touches through CDP: Playwright's touchscreen only taps, a stick needs the drag. */
async function drag(cdp: CDPSession, from: [number, number], to: [number, number], steps = 8): Promise<void> {
  const point = (x: number, y: number) => [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(...from) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps) });
  }
}
const release = (cdp: CDPSession) => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

/** Taps "Walk", waits for the walk and for nipplejs to listen in both stick zones. */
async function startWalk(page: Page): Promise<void> {
  await page.getByTestId('mempool3d-walk-toggle').tap();
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
  await page.waitForFunction(() => {
    const l = document.querySelector('app-mempool-3d .touch-joy-zone-left');
    return !!(l && l.childElementCount > 0 && document.querySelector('app-mempool-3d .touch-joy-zone-right'));
  }, undefined, { polling: 100 });
  // Standing still on the floor before the first move.
  await tick(page, 60);
}

test.describe('the block cube field on a phone', () => {
  test.beforeEach(async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: blockSet(400) })};`);
    await page.goto('/e2e/mempool-3d');
    // The harness stage is 600 px; on a 412 px phone it fits the screen, as the block page's does.
    await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
    expect(errors).toEqual([]);
  });

  test('starts on the low tier: one device pixel per CSS pixel, no refined frame', async ({ page }) => {
    // The test browser draws in software; a phone names its GPU.
    await page.addInitScript(() => {
      const UNMASKED_RENDERER_WEBGL = 0x9246;
      const real = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (this: WebGL2RenderingContext, name: number) {
        return name === UNMASKED_RENDERER_WEBGL ? 'Mali-G715' : real.call(this, name);
      };
    });
    await page.reload();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
    const { quality } = await debug(page);
    expect(quality.auto).toBe(true);
    expect(quality.rung).toBe(7);
    expect(quality.look.pixelRatio).toBe(1);
    expect(quality.look.refined).toBe(false);
  });

  test('without a GPU it starts one rung lower, where the shadows are off', async ({ page }) => {
    const { quality } = await debug(page);
    expect(quality.auto).toBe(true);
    expect(quality.rung).toBe(8);
    expect(quality.look.shadows).toBe(0);
  });

  test('a tap starts the walk and shows the sticks, the left stick walks forward and stops on release', async ({ page }) => {
    await startWalk(page);
    const cdp = await page.context().newCDPSession(page);
    const [x, y] = await centreOf(page, LEFT);
    const before = await debug(page);
    await drag(cdp, [x, y], [x, y - STICK_PX]);
    expect((await debug(page)).joy.fwd, 'pushing up reports no forward deflection').toBeGreaterThan(0);
    await tick(page, 30);
    const after = await debug(page);
    // Forward is the camera's yaw direction (-Z at yaw 0).
    const yaw = before.camRot[1];
    const dx = after.pos[0] - before.pos[0];
    const dz = after.pos[2] - before.pos[2];
    const forward = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
    expect(forward, 'the walker did not move forward').toBeGreaterThan(0.3);
    await release(cdp);
    expect((await debug(page)).joy).toEqual({ fwd: 0, right: 0 });
  });

  test('the right stick turns the view', async ({ page }) => {
    await startWalk(page);
    const cdp = await page.context().newCDPSession(page);
    const [x, y] = await centreOf(page, RIGHT);
    const yaw = (await debug(page)).camRot[1];
    await drag(cdp, [x, y], [x + STICK_PX, y]);
    expect((await debug(page)).look.x).toBeGreaterThan(0);
    await page.waitForFunction(
      (start) => ((window as unknown as Win).__mempool3d?.camRot[1] ?? start) < start - 0.1,
      yaw,
      { polling: 'raf' },
    );
    await release(cdp);
    expect((await debug(page)).look).toEqual({ x: 0, y: 0 });
  });

  test('the jump button jumps on a tap', async ({ page }) => {
    await startWalk(page);
    expect((await debug(page)).onFloor).toBe(true);
    await page.locator(JUMP).tap();
    await tick(page, 2);
    const d = await debug(page);
    expect(d.vel[1], 'no upward speed after the jump').toBeGreaterThan(0);
    expect(d.onFloor).toBe(false);
  });

  test('a tap leads back to the view', async ({ page }) => {
    await startWalk(page);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
  });
});
