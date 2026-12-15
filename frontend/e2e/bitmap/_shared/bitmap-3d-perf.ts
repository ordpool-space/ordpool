import { expect, Page, test } from '@playwright/test';
import { loadBitmapFixture, mountFixture, readDebug, waitForState } from './bitmap-3d-debug';

/**
 * Performance guards for the bitmap 3D renderer, shared by the desktop and
 * mobile projects (the renderer takes a different branch on each: mobile
 * skips SSAA + SAO and halves the shadow map).
 *
 * These assert mechanisms, not wall-clock times. A shared CI runner's clock
 * is far too noisy to gate on, but "is the octree built?" and "how big is
 * the heap?" are stable, and they name the expensive step: the collision
 * octree is built only when the walk starts, never on mount, so a visitor
 * who only looks at the orbit view never pays for it.
 *
 * Timings are measured and attached to the report for trend-watching, but
 * only an absurd value fails the run.
 */

/** usedJSHeapSize in MB. Chromium-only and coarsely bucketed, which is fine
 *  for a signal whose regression is a factor of thirty. */
const heapMB = (page: Page) =>
  page.evaluate(() => {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return m ? Math.round(m.usedJSHeapSize / 1048576) : null;
  });

/**
 * Ceiling for a worst-case bitmap. Measured at ~50 MB in a production build
 * and well under 300 MB against the unminified dev bundle the E2E server
 * serves. Generous on purpose: it catches an octree built on mount, not
 * a few megabytes either way.
 */
const HEAP_CEILING_MB = 600;

/**
 * Nothing should take this long. Purely a canary against a hang, such as
 * an octree built on mount instead of on the walk.
 *
 * waitForState below is given more than this on purpose: at its 30 s
 * default the wait would abort first and the canary could never fire, so a
 * regression would surface as an opaque wait timeout instead of a named
 * budget.
 */
/**
 * Heap in MB after a forced collection, read through the DevTools protocol.
 * performance.memory is bucketed and uncollected, too coarse to separate
 * the octree from garbage; this is exact.
 */
const gcHeapMB = async (page: Page): Promise<number> => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  return Math.round(usedSize / 1048576);
};

/**
 * What entering the walk may add to the heap on block 500,000. Measured in
 * this harness (desktop, dev build) as the growth from orbit to walk: 226
 * MB when the octree's root box is the layout's flat bounding box, 46 MB
 * with a cubic root. The ceiling sits between the two, so only the flat
 * root reaches it.
 */
const OCTREE_CEILING_MB = 120;

const MOUNT_CEILING_MS = 45_000;
const MOUNT_WAIT_MS = MOUNT_CEILING_MS + 15_000;

export const bitmapPerfSuite = (label: string): void => {
  // Block 500,000: the widest layout of any block sampled (160 units from
  // 2701 old-style large-value txs), which is what the octree's cost scales
  // with. Worst case, not biggest block.
  const fixture = loadBitmapFixture(500_000);

  test.describe(`bitmap-3d performance (${label})`, () => {
    test('the collision octree is built only once the walk is entered', async ({ page }) => {
      await mountFixture(page, fixture.sizes);
      await waitForState(page, 'orbit');

      // Orbiting never consults the octree, so it must not exist yet: this
      // is what keeps a 3D mount cheap for the many visitors who never walk.
      expect((await readDebug(page)).octreeBuilt).toBe(false);

      await page.getByTestId('e2e-enter-pfp').click();
      await waitForState(page, 'pfp');
      expect((await readDebug(page)).octreeBuilt).toBe(true);
    });

    test('a worst-case bitmap mounts quickly and keeps the heap flat', async ({ page }, testInfo) => {
      const startedAt = Date.now();
      await mountFixture(page, fixture.sizes);
      await waitForState(page, 'orbit', MOUNT_WAIT_MS);
      const mountMs = Date.now() - startedAt;

      const mb = await heapMB(page);
      testInfo.annotations.push(
        { type: 'perf', description: `${label}: mount-to-orbit ${mountMs} ms, heap ${mb ?? 'n/a'} MB, ${fixture.sizes.length} cubes` },
      );

      expect(mountMs).toBeLessThan(MOUNT_CEILING_MS);
      if (mb !== null) expect(mb).toBeLessThan(HEAP_CEILING_MB);
    });

    test('the walk\'s collision tree stays compact on the widest layout', async ({ page }, testInfo) => {
      await mountFixture(page, fixture.sizes);
      await waitForState(page, 'orbit', MOUNT_WAIT_MS);
      const orbit = await gcHeapMB(page);

      await page.getByTestId('e2e-enter-pfp').dispatchEvent('click');
      await waitForState(page, 'pfp', MOUNT_WAIT_MS);
      const walk = await gcHeapMB(page);

      testInfo.annotations.push(
        { type: 'perf', description: `${label}: heap after GC ${orbit} MB orbiting, ${walk} MB walking` },
      );
      expect(walk - orbit, 'heap the collision octree adds on entering the walk').toBeLessThan(OCTREE_CEILING_MB);
    });
  });
};
