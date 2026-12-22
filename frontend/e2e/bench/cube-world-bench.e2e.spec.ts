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
 *
 * It runs in CI (.github/workflows/cube-world-bench.yml), one runner per profile with nothing
 * beside it. A runner is slower than an M4, so the throttled CPU is slower than the phone's too.
 * Every rung is measured in several rounds, every other round from the last rung to the first:
 * a drift of the machine or of the walk then does not favour one end of the ladder. The spread
 * between the rounds says how far a difference between two rungs can be trusted.
 *
 * Output: a table on the console, in the CI job's summary, and bench.json under the test's
 * output directory.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { expect, test } from '@playwright/test';

const PROFILES = {
  pixel8: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, cpuThrottling: 6.3 },
  fullhd: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, cpuThrottling: 1 },
} as const;
const profileName = (process.env['PROFILE'] ?? 'pixel8') as keyof typeof PROFILES;
const profile = PROFILES[profileName];
const SECONDS = Number(process.env['BENCH_SECONDS'] ?? 3);
const ROUNDS = Number(process.env['BENCH_ROUNDS'] ?? 3);

/** What one round reports of one rung (`RungMeasure` in quality-driver.ts). */
interface Measure { rung: number; look: unknown; frames: number; medianMs: number; p95Ms: number; busyMs: number; calls: number; triangles: number }

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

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
  const rounds: Measure[][] = [];
  for (let i = 0; i < ROUNDS; i++) {
    const order = i % 2 ? [...rungs].reverse() : rungs;
    rounds.push(await page.evaluate(([r, s]) => (window as any).__mempool3d.bench(r, s), [order, SECONDS] as const));
  }
  const rows = rungs.map((rung) => {
    const measures = rounds.map((round) => round.find((m) => m.rung === rung) as Measure);
    const medians = measures.map((m) => m.medianMs);
    return {
      rung,
      fps: +(1000 / median(medians)).toFixed(1),
      'frame ms': +median(medians).toFixed(1),
      'rounds ms': `${Math.min(...medians).toFixed(1)} to ${Math.max(...medians).toFixed(1)}`,
      'p95 ms': +median(measures.map((m) => m.p95Ms)).toFixed(1),
      'script ms': +median(measures.map((m) => m.busyMs)).toFixed(1),
      calls: median(measures.map((m) => m.calls)),
      triangles: median(measures.map((m) => m.triangles)),
    };
  });
  const cpu = `${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores`;
  const title = `Cube field, profile ${profileName} (${renderer}; ${cpu}; ${ROUNDS} rounds of ${SECONDS} s per rung)`;
  // eslint-disable-next-line no-console
  console.log(title);
  // eslint-disable-next-line no-console
  console.table(rows);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) {
    const line = (cells: unknown[]) => `| ${cells.join(' | ')} |\n`;
    const heads = Object.keys(rows[0]);
    appendFileSync(summary, `### ${title}\n\n${line(heads)}${line(heads.map(() => '---'))}${rows.map((row) => line(Object.values(row))).join('')}\n`);
  }
  const out = { profile: profileName, settings: profile, renderer, cpu, seconds: SECONDS, date: new Date().toISOString(), rows, rounds };
  writeFileSync(test.info().outputPath('bench.json'), JSON.stringify(out, null, 2));
  // No bound on a time, but every rung of every round must have drawn, or the table says nothing.
  expect(rounds.flat().filter((m) => m.frames === 0).map((m) => m.rung)).toEqual([]);
});
