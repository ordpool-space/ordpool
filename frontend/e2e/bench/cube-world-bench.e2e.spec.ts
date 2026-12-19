/**
 * Benchmark of the block's cube field, rung by rung of the quality ladder (cube-quality.ts), as
 * a tool run on purpose: `npm run ordpool-bench` (BENCH=1, not part of the e2e suite, no
 * assertion on a number).
 *
 * Real:   the component, three.js, WebGL, the walk, the faces of the near cubes.
 * Faked:  the transactions (a generated set the size of a full block) and their full form.
 *
 * Profiles (PROFILE=pixel8 | fullhd), after SolarTournament's e2e/profiles.ts: the Pixel 8 is
 * emulated by its screen (915x412 landscape, 2.625 device pixels per CSS pixel, touch) and its
 * CPU, slowed by CDP Emulation.setCPUThrottlingRate 6.3, the rate at which SolarTournament's
 * Speedometer 2.0 run on an M4 matched the phone's published score (its e2e/README.md). The GPU
 * cannot be slowed: the test browser draws in software (SwiftShader), so the frame times
 * compare the rungs with each other at the phone's pixel count; they are not the phone's.
 * Run on a quiet machine only (load below 3), and never next to other tests.
 *
 * Output: a table on the console and bench.json under the test's output directory.
 */
import { expect, test } from '@playwright/test';

const PROFILES = {
  pixel8: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, cpuThrottling: 6.3 },
  fullhd: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, cpuThrottling: 1 },
} as const;
const profileName = (process.env['PROFILE'] ?? 'pixel8') as keyof typeof PROFILES;
const profile = PROFILES[profileName];
const SECONDS = Number(process.env['BENCH_SECONDS'] ?? 3);

const txid = (n: number) => n.toString(16).padStart(8, '0').repeat(8);
/** A full block's worth: mostly small transactions over a spread of fee rates, a few large ones. */
function blockSet(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const vsize = i % 60 === 0 ? 12_000 : 140 + (i % 9) * 45;
    return { txid: txid(i + 1), fee: Math.round(vsize * (1 + (i % 31) * 1.7)), vsize, value: 25_000 + i };
  });
}

test.use({ viewport: profile.viewport, deviceScaleFactor: profile.deviceScaleFactor, isMobile: profile.isMobile, hasTouch: profile.hasTouch });

test(`cube field rung by rung on ${profileName}`, async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: blockSet(3000) })};`);
  await page.goto('/e2e/mempool-3d');
  await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
  await page.waitForFunction(() => (window as any).__mempool3d?.layout != null, undefined, { polling: 100 });
  if (profile.cpuThrottling > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuThrottling });
  }
  const rungs = Array.from({ length: await page.evaluate(() => (window as any).__mempool3d.ladderLength as number) }, (_, i) => i);
  const renderer = await page.evaluate(() => (window as any).__mempool3d.quality.renderer as string);
  const result = await page.evaluate(([r, s]) => (window as any).__mempool3d.bench(r, s), [rungs, SECONDS] as const);
  const rows = (result as Array<Record<string, unknown>>).map((row) => ({ ...row, look: JSON.stringify(row['look']) }));
  // eslint-disable-next-line no-console
  console.log(`profile ${profileName}, renderer ${renderer}`);
  // eslint-disable-next-line no-console
  console.table(rows.map(({ look, ...rest }) => rest));
  const out = { profile: profileName, settings: profile, renderer, seconds: SECONDS, date: new Date().toISOString(), rungs: result };
  require('fs').writeFileSync(test.info().outputPath('bench.json'), JSON.stringify(out, null, 2));
  expect((result as unknown[]).length).toBe(rungs.length);
});
