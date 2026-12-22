/**
 * @test-kind e2e
 * Real:   the Angular app on `ng serve -c ordpool-e2e` (no proxy, nothing leaves localhost), the bitmap-3d renderer with its composer (SSAA + ambient occlusion), headless Chromium (Desktop Chrome)
 * Faked:  the bitmap sizes (window.__bitmap3dFixture from e2e/bitmap/fixtures/bitmap-800000.json); for the failed build, a ResizeObserver that throws once the renderer's canvas exists
 * Proves: a resize draws straight to the screen and refines only once the size holds still; a build that fails half way stops its frame loop
 */
import { expect, Page, test } from '@playwright/test';

import { REFINE_DELAY_MS } from '../../../src/app/components/_ordpool/cube-world/cube-stage';
import { loadBitmapFixture, mountFixture, readDebug, waitForState } from '../_shared/bitmap-3d-debug';

const fixture = loadBitmapFixture();

/** Resolve after `n` animation frames, through the rAF the counter below does not see. */
const uncountedFrames = (page: Page, n: number) =>
  page.evaluate((count) => new Promise<void>((done) => {
    const raf = (window as unknown as { __uncountedRaf: typeof requestAnimationFrame }).__uncountedRaf;
    let left = count;
    const step = () => (--left <= 0 ? done() : raf(step));
    raf(step);
  }), n);

test.describe('bitmap-3d render path', () => {
  test('a resize draws straight, and the refined frame follows once the size holds', async ({ page }) => {
    // The test browser draws in software and would start on the low tier, which draws no refined frame: the high tier is pinned.
    await page.addInitScript(() => localStorage.setItem('ordpool.cube-quality', JSON.stringify({ choice: 'high' })));
    // The refined frame follows REFINE_DELAY_MS after the last change. On a
    // busy machine two size changes can lie farther apart than that, and the
    // size then really has held; during the resize below the wait is longer.
    await page.addInitScript((delay) => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        real(cb, ms === delay && (window as unknown as { __slowRefine?: boolean }).__slowRefine ? 3000 : ms, ...args)) as typeof window.setTimeout;
    }, REFINE_DELAY_MS);
    await mountFixture(page, fixture.sizes);
    await waitForState(page, 'orbit');
    await expect.poll(async () => (await readDebug(page)).refinedFrames, { message: 'no refined still frame in orbit' }).toBeGreaterThan(0);
    const before = await readDebug(page);

    // Three size changes in a row, a frame apart, as a dragged edge sends them.
    const during = await page.evaluate(async () => {
      (window as unknown as { __slowRefine: boolean }).__slowRefine = true;
      const host = document.querySelector('[data-testid="bitmap-3d-renderer"]') as HTMLElement;
      const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
      for (const w of [560, 520, 480]) {
        host.style.width = `${w}px`;
        await frame();
        await frame();
      }
      const d = (window as unknown as { __bitmap3d: { refinedFrames: number; directFrames: number } }).__bitmap3d;
      return { refinedFrames: d.refinedFrames, directFrames: d.directFrames };
    });

    expect(during.refinedFrames, 'a resize drew a refined frame').toBe(before.refinedFrames);
    expect(during.directFrames, 'the resize drew nothing').toBeGreaterThan(before.directFrames);
    await expect.poll(async () => (await readDebug(page)).refinedFrames, { message: 'no refined frame after the size held' })
      .toBeGreaterThan(before.refinedFrames);
  });

  test('a build that fails after its frame loop started stops the loop', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      // Every rAF the page asks for is counted. zone.js wraps the callbacks,
      // so the frame loop cannot be told apart by name; once the page is
      // otherwise idle, a count that still grows is a loop still running.
      const w = window as unknown as { __rafCalls: number; __uncountedRaf: typeof requestAnimationFrame };
      w.__rafCalls = 0;
      const raf = window.requestAnimationFrame.bind(window);
      w.__uncountedRaf = raf;
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        w.__rafCalls++;
        return raf(cb);
      };
      const Real = window.ResizeObserver;
      window.ResizeObserver = class extends Real {
        constructor(cb: ResizeObserverCallback) {
          if (document.querySelector('[data-testid="bitmap-3d-renderer"] canvas')) {
            throw new Error('test: ResizeObserver unavailable');
          }
          super(cb);
        }
      };
    });
    await mountFixture(page, fixture.sizes);
    await expect.poll(() => errors.some((e) => e.includes('bitmap 3D view failed to start')), {
      message: 'the build did not fail where the test makes it fail',
    }).toBe(true);
    const calls = () => page.evaluate(() => (window as unknown as { __rafCalls: number }).__rafCalls);
    expect(await calls(), 'no frame was ever requested, so this test proves nothing').toBeGreaterThan(0);

    const at = await calls();
    await uncountedFrames(page, 30);
    const later = await calls();

    expect(later, 'the frame loop kept running after the failed build').toBe(at);
    expect(await page.locator('[data-testid="bitmap-3d-renderer"] canvas').count()).toBe(0);
  });
});

test.describe('bitmap-3d framing', () => {
  // The square stage in the page, a phone held upright and a wide desktop
  // screen, the three shapes the stage takes.
  for (const [label, width, height] of [['square', 600, 600], ['portrait', 390, 844], ['landscape', 1440, 900]] as const) {
    test(`the iso pose shows the whole land on a ${label} stage, and fills it`, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      await mountFixture(page, fixture.sizes);
      await waitForState(page, 'orbit');
      await page.evaluate(([w, h]) => {
        const host = document.querySelector('[data-testid="bitmap-3d-renderer"]') as HTMLElement;
        host.style.maxWidth = 'none';
        host.style.aspectRatio = 'auto';
        host.style.width = `${w}px`;
        host.style.height = `${h}px`;
      }, [width, height]);
      await expect.poll(async () => (await readDebug(page)).aspect).toBeCloseTo(width / height, 3);

      const { x, y } = (await readDebug(page)).sceneExtentNdc;
      expect(Math.max(x, y), 'a corner of the land is outside the view').toBeLessThanOrEqual(1);
      // The fit leaves padding on the tighter axis only; on that axis the
      // land reaches close to the edge instead of floating small in the middle.
      expect(Math.max(x, y), 'the land does not fill the view').toBeGreaterThan(0.9);
      // Every shader of the scene compiled: three reports a failed one as a
      // console error and draws on without it.
      expect(errors).toEqual([]);
    });
  }
});
