/**
 * The mempool cube field (Mempool3dComponent) in a real browser.
 *
 * Real:   the component, three.js, WebGL, the layout, the motion, the walk and its collision.
 * Faked:  the transactions. No websocket and no backend: the spec mounts /e2e/mempool-3d with a
 *         generated set (window.__mempool3dFixture) and pushes later sets through
 *         window.__mempool3dPush, the way a projected-block update arrives.
 */
import { expect, Page, test } from '@playwright/test';

interface Tx { txid: string; fee: number; vsize: number; value: number; rate?: number }
interface Hook {
  state: 'orbit' | 'fly-in' | 'walk' | 'fly-out';
  cubes: number;
  moving: boolean;
  refinedFrames: number;
  layout: { width: number; depth: number; count: number } | null;
  target(txid: string): { x: number; z: number; size: number } | null;
  pose(txid: string): { x: number; y: number; z: number; size: number; scale: number } | null;
  pos: [number, number, number];
  onFloor: boolean;
  sceneExtentNdc: { x: number; y: number };
  tick(frames?: number, dt?: number): void;
  setKey(code: string, down: boolean): void;
}
type Win = { __mempool3d?: Hook; __mempool3dPush?: (txs: Tx[]) => void };

/** A 64-digit txid from a number, so the set is the same on every run. */
const txid = (n: number) => n.toString(16).padStart(8, '0').repeat(8);

/** A mempool-like set: mostly small transactions over a spread of fee rates, a few large ones. */
function mempoolSet(count: number): Tx[] {
  const txs: Tx[] = [];
  for (let i = 0; i < count; i++) {
    const vsize = i % 50 === 0 ? 20_000 : 140 + (i % 7) * 60;
    const rate = 1 + (i % 23) * 2.5;
    txs.push({ txid: txid(i + 1), fee: Math.round(vsize * rate), vsize, value: 0 });
  }
  return txs;
}

const hook = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as Win).__mempool3d;
  return h ? { state: h.state, cubes: h.cubes, moving: h.moving, refinedFrames: h.refinedFrames, layout: h.layout, pos: h.pos, onFloor: h.onFloor, extent: h.sceneExtentNdc } : null;
});

async function mount(page: Page, txs: Tx[]): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: txs })};`);
  await page.goto('/e2e/mempool-3d');
  await expect(page.getByTestId('mempool-3d')).toBeAttached();
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  return errors;
}

const push = (page: Page, txs: Tx[]) => page.evaluate((t) => (window as unknown as Win).__mempool3dPush?.(t), txs);
const target = (page: Page, id: string) => page.evaluate((i) => (window as unknown as Win).__mempool3d?.target(i) ?? null, id);
const pose = (page: Page, id: string) => page.evaluate((i) => (window as unknown as Win).__mempool3d?.pose(i) ?? null, id);
const settled = (page: Page) => page.waitForFunction(() => (window as unknown as Win).__mempool3d?.moving === false, undefined, { polling: 100 });

test.describe('mempool 3D field', () => {
  for (const [label, width, height] of [['square', 600, 600], ['portrait phone', 390, 844], ['landscape', 1440, 900]] as const) {
    test(`shows every transaction as a cube and frames the whole field on a ${label} screen`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const txs = mempoolSet(800);
      const errors = await mount(page, txs);
      await settled(page);
      const h = await hook(page);
      expect(h?.cubes).toBe(800);
      expect(h?.layout?.count).toBe(800);
      const e = h?.extent ?? { x: 2, y: 2 };
      expect(Math.max(e.x, e.y), 'a corner of the field is outside the view').toBeLessThanOrEqual(1);
      expect(Math.max(e.x, e.y), 'the field does not fill the view').toBeGreaterThan(0.9);
      expect(errors).toEqual([]);
    });
  }

  test('draws the still field refined once the rain is over', async ({ page }) => {
    await mount(page, mempoolSet(300));
    await settled(page);
    await expect.poll(async () => (await hook(page))?.refinedFrames ?? 0, { message: 'no refined frame after the cubes settled' }).toBeGreaterThan(0);
  });

  test('an update drops new cubes in from above, lifts the gone ones off, and moves the rest', async ({ page }) => {
    const txs = mempoolSet(300);
    await mount(page, txs);
    await settled(page);

    // The highest fee rate takes the first slot; whatever held it moves on.
    const first = '00000000'.repeat(8);
    const beforeFirstSlot = txs.find((t) => (t.fee / t.vsize) === Math.max(...txs.map((x) => x.fee / x.vsize)))?.txid ?? '';
    expect(await target(page, beforeFirstSlot)).toMatchObject({ x: 0, z: 0 });
    const gone = txs[5].txid;
    const next = [...txs.filter((t) => t.txid !== gone), { txid: first, fee: 100_000, vsize: 140, value: 0 }];
    await push(page, next);

    // The newcomer is headed for the first slot, and starts above the floor or out of sight.
    expect(await target(page, first)).toMatchObject({ x: 0, z: 0 });
    const start = await pose(page, first);
    expect(start !== null && (start.y > 0 || start.scale === 0), 'the new cube started on the floor').toBe(true);
    expect(await target(page, beforeFirstSlot)).not.toMatchObject({ x: 0, z: 0 });
    // The gone one is still drawn while it lifts off, and no longer a target.
    expect(await target(page, gone)).toBeNull();
    expect((await hook(page))?.cubes).toBe(301);

    await settled(page);
    expect(await pose(page, first)).toMatchObject({ x: 0, y: 0, z: 0, scale: 1 });
    expect(await pose(page, gone)).toBeNull();
    expect((await hook(page))?.cubes).toBe(300);
  });
});

test.describe('mempool 3D walk', () => {
  // Nine cubes of edge 4 pack 3 x 3. The walk starts in front of the field's
  // centre line, which runs through the middle column, looking into it.
  const blocks: Tx[] = Array.from({ length: 9 }, (_, i) => ({ txid: txid(i + 1), fee: 2000 * (10 - i), vsize: 2000, value: 0 }));

  test('walks forward and stops at the face of the cube in the way', async ({ page }) => {
    await mount(page, blocks);
    await settled(page);
    const field = (await hook(page))?.layout;
    expect(field).toEqual({ width: 12, depth: 12, count: 9 });

    await page.getByTestId('mempool3d-walk-toggle').click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    const start = (await hook(page))!.pos; // why: the hook exists, the walk state was read from it
    await page.evaluate(() => (window as unknown as Win).__mempool3d?.setKey('KeyW', true));
    await page.evaluate(() => (window as unknown as Win).__mempool3d?.tick(300));
    const end = (await hook(page))!.pos; // why: as above

    // The front row's near face, in world units: the field's corner is at
    // (-43, -43) and a cube is 3.5 deep in a 4-unit slot.
    const face = 8 + 3.5 - 43;
    expect(end[2], 'the walk did not move forward').toBeLessThan(start[2] - 1);
    expect(end[2], 'the walk went into the cube').toBeGreaterThanOrEqual(face + 0.22 - 0.01);
    expect(end[2], 'the walk stopped short of the cube').toBeLessThan(face + 0.5);
  });

  test('leaves the walk back to the view', async ({ page }) => {
    await mount(page, blocks);
    await settled(page);
    const toggle = page.getByTestId('mempool3d-walk-toggle');
    await toggle.click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const e = (await hook(page))?.extent ?? { x: 2, y: 2 };
    expect(Math.max(e.x, e.y)).toBeLessThanOrEqual(1);
  });
});

test.describe('mempool 3D with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('puts the cubes in place without the rain', async ({ page }) => {
    const txs = mempoolSet(200);
    await mount(page, txs);
    // Read right after the first layout: with the rain, most cubes would
    // still be waiting or falling for a couple of seconds.
    const poses = await page.evaluate((ids) => ids.map((i) => (window as unknown as Win).__mempool3d?.pose(i)), txs.map((t) => t.txid));
    expect(poses.filter((p) => !p || p.y !== 0 || p.scale !== 1)).toEqual([]);
  });
});
