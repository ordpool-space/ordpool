import { CDPSession, expect, Page } from '@playwright/test';

import { Bitmap3dDebug, readDebug, tick, waitForState } from './bitmap-3d-debug';

/**
 * Helpers for the input specs: every way a reader drives the 3D scene
 * (keys, mouse, wheel, touch, the on-screen sticks) is sent as real input
 * through Playwright or CDP, and the effect is read back off the renderer's
 * debug hook.
 */

type Win = Window & { __bitmap3d?: Bitmap3dDebug; __lockRequests?: number };

/** Enter the walk through the e2e harness button and wait for the state. */
export const enterPfp = async (page: Page): Promise<void> => {
  await waitForState(page, 'orbit');
  // dispatchEvent skips the actionability check: the canvas animates, so
  // Playwright considers the page permanently unstable.
  await page.getByTestId('e2e-enter-pfp').dispatchEvent('click');
  await waitForState(page, 'pfp');
};

/**
 * Whether a browser grants a pointer lock to an automated page differs by
 * platform (headless Chromium on Linux grants it, on macOS it does not), so
 * the walk's requests are counted and never granted. A test that needs the
 * lock held stands in for it with `standInPointerLock`.
 */
export const countPointerLockRequests = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const w = window as unknown as { __lockRequests: number };
    w.__lockRequests = 0;
    HTMLCanvasElement.prototype.requestPointerLock = function () {
      w.__lockRequests++;
      return Promise.resolve();
    } as typeof HTMLCanvasElement.prototype.requestPointerLock;
  });
};

export const lockRequests = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as Win).__lockRequests ?? -1);

/** Make the scene canvas the pointer-lock element and send the event the browser would send. */
export const standInPointerLock = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const canvas = document.querySelector('app-bitmap-3d-renderer canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });

/** The scene canvas's box, in the page's CSS pixels. */
export const canvasBox = async (page: Page) => {
  const box = await page.locator('app-bitmap-3d-renderer canvas').boundingBox();
  if (!box) { throw new Error('the scene canvas has no bounding box'); }
  return box;
};

/**
 * The player's horizontal displacement split into the camera's forward and
 * right axes. Yaw is camRot[1] under the camera's YXZ order: forward is
 * (-sin yaw, 0, -cos yaw), right is (cos yaw, 0, -sin yaw).
 */
export const splitByYaw = (from: number[], to: number[], yaw: number) => {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  return {
    forward: -Math.sin(yaw) * dx - Math.cos(yaw) * dz,
    right: Math.cos(yaw) * dx - Math.sin(yaw) * dz,
  };
};

/** Run physics frames until the player stands still on the floor. */
export const settle = async (page: Page): Promise<void> => {
  await tick(page, 120);
  await page.waitForFunction(() => {
    const d = (window as unknown as Win).__bitmap3d;
    if (!d) { return false; }
    d.tick(10);
    return d.onFloor && Math.hypot(d.vel[0], d.vel[1], d.vel[2]) < 1e-3;
  }, undefined, { polling: 100 });
};

/** Distance from the orbit camera to the point it orbits. */
export const orbitDistance = (d: Pick<Bitmap3dDebug, 'camPos' | 'orbitTarget'>): number =>
  Math.hypot(
    d.camPos[0] - d.orbitTarget[0],
    d.camPos[1] - d.orbitTarget[1],
    d.camPos[2] - d.orbitTarget[2],
  );

export const debug = readDebug;

/**
 * Raw multi-touch through CDP. Playwright's touchscreen only taps; a stick
 * drag, a pinch and a cancelled touch need the touch sequence itself.
 */
export class Touch {
  private constructor(private readonly cdp: CDPSession) {}

  static async open(page: Page): Promise<Touch> {
    return new Touch(await page.context().newCDPSession(page));
  }

  /** One frame of touch points; `type` is the CDP event type. */
  send(
    type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
    points: { x: number; y: number; id: number }[],
  ): Promise<unknown> {
    return this.cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(p => ({ x: p.x, y: p.y, id: p.id, radiusX: 1, radiusY: 1, force: 1 })),
    });
  }

  /** Move every point from its start to its end in `steps` frames, the fingers still down at the end. */
  async drag(
    paths: { id: number; from: [number, number]; to: [number, number] }[],
    steps = 8,
  ): Promise<void> {
    await this.send('touchStart', paths.map(p => ({ id: p.id, x: p.from[0], y: p.from[1] })));
    for (let i = 1; i <= steps; i++) {
      await this.send('touchMove', paths.map(p => ({
        id: p.id,
        x: p.from[0] + ((p.to[0] - p.from[0]) * i) / steps,
        y: p.from[1] + ((p.to[1] - p.from[1]) * i) / steps,
      })));
    }
  }

  end(): Promise<unknown> {
    return this.send('touchEnd', []);
  }
}

/** Centre of an element, in the page's CSS pixels. */
export const centreOf = async (page: Page, selector: string): Promise<[number, number]> => {
  const box = await page.locator(selector).boundingBox();
  if (!box) { throw new Error(`${selector} has no bounding box`); }
  return [box.x + box.width / 2, box.y + box.height / 2];
};

/** nipplejs is created asynchronously after walk entry; its UI in the zone says it is listening. */
export const waitForSticks = (page: Page) =>
  page.waitForFunction(() => {
    const l = document.querySelector('app-bitmap-3d-renderer .touch-joy-zone-left');
    const r = document.querySelector('app-bitmap-3d-renderer .touch-joy-zone-right');
    return !!(l && l.childElementCount > 0 && r);
  }, undefined, { polling: 100 });

export { expect };
