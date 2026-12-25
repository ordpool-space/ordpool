import { expect, Page, test } from '@playwright/test';
import { mountViewer } from '../_shared/bitmap-toolbar';

/**
 * A walk on a phone takes the whole screen, a tall shape the camera stands
 * further back for. Back in its place on the page the land fills its square
 * as it did before the walk.
 */
type Debug = { state: string; aspect: number; camPos: number[]; orbitTarget: number[] };
const camera = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as { __bitmap3d: Debug }).__bitmap3d;
  return { distance: Math.round(Math.hypot(...d.camPos.map((v, i) => v - d.orbitTarget[i])) * 10) / 10, aspect: Math.round(d.aspect * 100) / 100 };
});
const inState = (page: Page, state: string) =>
  page.waitForFunction((s) => (window as unknown as { __bitmap3d?: Debug }).__bitmap3d?.state === s, state, { polling: 100 });

for (const api of [true, false]) {
  test(`the land is as large after a walk as before it (${api ? 'browser fullscreen' : 'pinned by hand'})`, async ({ page }) => {
    if (!api) await page.addInitScript(() => { delete (Element.prototype as unknown as Record<string, unknown>).requestFullscreen; });
    await mountViewer(page);
    // The page's stages are wider than a phone, which shifts every tap: fit them.
    await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
    await page.getByTestId('bitmap-view-toggle').tap();
    await inState(page, 'orbit');
    const before = await camera(page);
    await page.getByTestId('bitmap-walk-toggle').tap();
    await inState(page, 'pfp');
    expect((await camera(page)).aspect).toBeLessThan(0.8);
    await page.getByTestId('bitmap-walk-toggle').tap();
    await inState(page, 'orbit');
    await expect.poll(async () => (await camera(page)).aspect).toBe(before.aspect);
    const after = await camera(page);
    expect(after, `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`).toEqual(before);
  });
}
