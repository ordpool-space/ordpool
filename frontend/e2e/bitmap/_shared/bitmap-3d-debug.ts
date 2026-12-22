import { expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Shared helpers + types for the bitmap-3d Playwright specs (desktop +
 * mobile). Lives outside both project testDirs so Playwright doesn't try
 * to execute it as a spec file.
 */

export interface Bitmap3dDebug {
  state: 'intro' | 'orbit' | 'fly-to-pfp' | 'pfp' | 'fly-to-iso' | 'exit-done';
  /** Frames drawn through the composer (SSAA + ambient occlusion). */
  refinedFrames: number;
  /** Frames drawn straight to the screen. */
  directFrames: number;
  playerState: 'idle' | 'walking' | 'running' | 'jumping' | 'falling';
  octreeBuilt: boolean;
  /** Largest |x| and |y| of the scene box's corners in normalised device coordinates; within 1 is fully in view. */
  sceneExtentNdc: { x: number; y: number };
  introMs: number;
  pos: [number, number, number];
  fov: number;
  /** The FOV the PFP camera eases towards this frame: 90 while running on the floor, 75 otherwise. */
  fovTarget: number;
  onFloor: boolean;
  vel: [number, number, number];
  joy: { fwd: number; right: number };
  look: { x: number; y: number };
  /** Camera position in world space. */
  camPos: [number, number, number];
  /** Camera Euler angles, order YXZ: [pitch, yaw, roll]. */
  camRot: [number, number, number];
  /** The point OrbitControls orbits around. */
  orbitTarget: [number, number, number];
  /** camera.aspect, which the resize path keeps equal to the host's width / height. */
  aspect: number;
  touchOn: boolean;
  pfpOn: boolean;
  tick(frames?: number, dt?: number): void;
  /** Stops (true) or restarts (false) the page's own walk physics and drawing. */
  hold(on: boolean): void;
  setKey(code: string, down: boolean): void;
  jump(): void;
}

type Win = Window & { __bitmap3d?: Bitmap3dDebug };

/**
 * Block 800,000 — canonical E2E bitmap. Healthy variety of cube sizes
 * (1-6) so step-up (size-1 auto-climb) and jump (size-2+) both get
 * exercised, immutable on-chain, lives in e2e/bitmap/fixtures/.
 *
 * Block 500,000 is the perf-guard fixture. Its 2701 txs carry old-style
 * large output values, so it packs into a 160-unit layout, the widest of
 * any block sampled, and layout width is what the collision octree's cost
 * scales with. It is the worst case, not the biggest block.
 */
export const loadBitmapFixture = (height = 800_000): { height: number; hash: string; sizes: number[] } =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../fixtures/bitmap-${height}.json`),
      'utf8',
    ),
  );

/** Plain payments, one per size, whose values draw at that size (the bitmap's log scale). Made-up txids, the same on every run. */
export const madeUpTransactions = (sizes: number[]) => sizes.map((size, i) => ({
  txid: (i + 1).toString(16).padStart(8, '0').repeat(8),
  fee: 1_000 + i,
  vsize: 141,
  value: 10 ** (size + 5),
  rate: 7,
  flags: '0',
}));

export const readDebug = (page: Page) =>
  page.evaluate(() => (window as unknown as Win).__bitmap3d!);

/**
 * In-browser polling for a state value. Avoids Node<->CDP roundtrip per
 * probe and unlike expect.poll catches transient values reliably. Bounded by
 * the runner config's per-wait bound (`actionTimeout`).
 */
export const waitForState = (page: Page, target: Bitmap3dDebug['state'], timeout?: number) =>
  page.waitForFunction(
    s => (window as unknown as Win).__bitmap3d?.state === s,
    target,
    { polling: 100, timeout },
  );

/**
 * Run N PFP physics frames at a fixed dt in-browser. Replaces real-time
 * rAF (which headless Chromium throttles to ~1Hz) with a deterministic
 * loop. 60 frames @ 1/60 dt = 1 simulated second.
 */
export const tick = (page: Page, frames: number) =>
  page.evaluate(n => (window as unknown as Win).__bitmap3d?.tick(n), frames);

/**
 * Hands the walk to the spec: the page's own frames stop stepping the
 * physics and drawing, so only `tick` moves the player and nothing is drawn
 * between the spec's calls. For specs that read physics only; a spec that
 * waits on frames (`polling: 'raf'`) must not hold.
 */
export const holdLoop = (page: Page) =>
  page.evaluate(() => (window as unknown as Win).__bitmap3d?.hold(true));

export const setKey = (page: Page, code: string, down: boolean) =>
  page.evaluate(
    args => (window as unknown as Win).__bitmap3d?.setKey(args.code, args.down),
    { code, down },
  );

/**
 * Hold `codes` for N frames, release them, and return the ground distance the
 * player covered. All in one call into the page: a call waits for the frame
 * being drawn, which takes seconds on a runner without a GPU, and frames drawn
 * between two calls would move the player by an amount the test does not know.
 */
export const distanceHolding = (page: Page, codes: string[], frames: number): Promise<number> =>
  page.evaluate(
    args => {
      const d = (): Bitmap3dDebug => (window as unknown as Win).__bitmap3d!;
      const [x, , z] = d().pos;
      for (const code of args.codes) d().setKey(code, true);
      d().tick(args.frames);
      for (const code of args.codes) d().setKey(code, false);
      const [endX, , endZ] = d().pos;
      return Math.hypot(endX - x, endZ - z);
    },
    { codes, frames },
  );

/**
 * Common beforeEach: inject the fixture via addInitScript so it's
 * available before the SPA boots, navigate to /e2e/bitmap-3d, assert
 * the renderer mounted.
 */
export const mountFixture = async (page: Page, sizes: number[]): Promise<void> => {
  await page.addInitScript(`window.__bitmap3dFixture = ${JSON.stringify({ sizes })};`);
  await page.goto('/e2e/bitmap-3d');
  await expect(page.getByTestId('bitmap-3d-renderer')).toBeAttached();
};
