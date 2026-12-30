import { test, expect, Page, Route } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { serveInscriptionAssets } from '../shared/inscription-assets';

/**
 * The block graph's hover tooltip on the test bench (/dev/tooltip-bench), at
 * phone, tablet and desktop size. The bench renders the real tooltip for every
 * case: real mainnet transactions from ordpool-parser's test data with their
 * artifacts parsed by the real parser, the ord and Esplora answers captured in
 * src/resources/tooltip-bench/, and the states no capture covers (loading,
 * error, none, every tag, extreme numbers, audit). The bench reaches no host.
 *
 * Content: every panel has the one panel width, nothing inside it reaches
 * past its edges, its background is opaque, and a captured transaction's panel
 * stays short enough for a laptop screen.
 * Placement: every case at nine cursor positions sits inside the viewport and
 * leaves the cursor uncovered.
 */

const FRONTEND = path.join(__dirname, '..', '..');
const FIXTURES = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'src/resources/tooltip-bench/txs.json'), 'utf8')) as { cases: unknown[] };
/** The captured transactions, the 13-edict case renamed to the reserved rune, and the seven synthetic states (tooltip-bench.cases.ts). */
const CASE_COUNT = FIXTURES.cases.length + 1 + 7;
/** Synthetic cases that do not describe a real transaction: every tag at once. */
const NOT_A_REAL_TX = new Set(['every-tag']);

const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

/** The panel's CSS width: 360px, at most the viewport less 20px (block-overview-tooltip.component.scss). */
const panelWidth = (viewport: number): number => Math.min(360, viewport - 20);
/**
 * The tallest panel a captured transaction may have: a 768px laptop screen
 * less the header bar and the 10px gaps. Above it the panel no longer fits
 * beside the cursor and has to scroll.
 */
const MAX_PANEL_HEIGHT = 700;
const PLACEMENTS = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];
const TOLERANCE = 0.5;

/**
 * Our backend's answers to /preview/<id> and /content/<id> for the
 * inscriptions the tooltips preview and everything those previews load,
 * captured by scripts/tooltip-bench-fixtures.mjs. ordpool.space redirects both
 * paths to api.ordpool.space (src/_redirects); the dev server has no backend.
 * An id outside the capture answers 404, which the console check reports.
 */
const PREVIEWS = (JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/previews.json'), 'utf8')) as {
  responses: Record<string, { status: number; contentType: string | null; body: string }>;
}).responses;

async function serveInscriptionContent(page: Page): Promise<void> {
  await page.route(/\/(preview|content)\/[0-9a-f]{64}i\d+$/, (route: Route) => {
    const { pathname } = new URL(route.request().url());
    const hit = PREVIEWS[pathname.slice(1)];
    if (!hit) { return route.fulfill({ status: 404, contentType: 'text/plain', body: `not captured: ${pathname}` }); }
    return route.fulfill({ status: hit.status, contentType: hit.contentType ?? 'application/octet-stream', body: Buffer.from(hit.body, 'base64') });
  });
}

/**
 * Inscriptions whose own content is broken: ordinals.com shows the same error
 * for them, and ordinals.com is the reference for how an inscription renders,
 * so ordpool renders them as broken too. Each entry names the inscription and
 * the exact error its preview logs; any other console error fails the test.
 */
const BROKEN_INSCRIPTIONS = [
  {
    // Content type model/gltf-binary, body a tapscript with a nested envelope:
    // model-viewer cannot parse it. ordinals.com/preview/<id> logs the same SyntaxError.
    // The origin is the one playwright.config.ts pins (E2E_ORIGIN).
    inscription: '77d65876e2e3a9a2efda8fbe6b73a95faa9cf36e0c400e7ac44fb35d4f673e55i0',
    error: /^SyntaxError: Unexpected token .* is not valid JSON\n(\s+at .*\n)*\s+at http:\/\/127\.0\.0\.1:4242\/resources\/inscription-assets\/preview-model-viewer\.js:\d+:\d+ @ http:\/\/127\.0\.0\.1:4242\/resources\/inscription-assets\/preview-model-viewer\.js$/,
  },
];

/** The collected errors no entry of BROKEN_INSCRIPTIONS explains. */
const unexplained = (errors: string[]): string[] => errors.filter((e) => !BROKEN_INSCRIPTIONS.some((b) => b.error.test(e)));

/** Console errors and uncaught page errors, collected for the whole test. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(`${m.text()} @ ${m.location().url}`); } });
  page.on('pageerror', (e) => errors.push(`uncaught: ${e.message}`));
  return errors;
}

/** A high rate, so the dollar values take their widest realistic width. */
const USD = 250_000;

async function openBench(page: Page): Promise<void> {
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    ws.onMessage(() => undefined);
    ws.send(JSON.stringify({ loadingIndicators: {}, conversions: { time: Math.floor(Date.now() / 1000), USD } }));
  });
  await serveInscriptionAssets(page);
  await serveInscriptionContent(page);
  await page.goto('/dev/tooltip-bench');
  await expect(page.getByTestId('bench-cases')).toHaveAttribute('data-count', String(CASE_COUNT));
  // Every rune and delegate fact has arrived: no loader left except the loading state's own.
  await expect(page.locator('section.case:not([data-testid="bench-case-state-loading"]) .skeleton-loader')).toHaveCount(0);
  await expect(page.getByTestId('bench-case-state-loading')).toContainText('Loading');
}

for (const width of [360, 1440]) {
  test(`the largest amounts and their dollar values each stay whole and inside their cell (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openBench(page);
    const panel = page.getByTestId('bench-case-huge-numbers');
    await expect(panel.getByTestId('tooltip-amount')).toHaveText('20\u00a0999\u00a0999.99990000\u00a0BTC ($5,249,999,999,975.00)');
    await expect(panel.getByTestId('tooltip-fee')).toHaveText('0.99999999\u00a0BTC ($250,000.00)');
    for (const cell of ['tooltip-amount', 'tooltip-fee']) {
      const halves = await panel.getByTestId(cell).evaluate((td) => {
        const room = td.getBoundingClientRect();
        return Array.from(td.querySelectorAll('.money')).map((half) => {
          const range = document.createRange();
          range.selectNodeContents(half);
          const boxes = Array.from(range.getClientRects());
          return {
            lines: new Set(boxes.map((b) => Math.round(b.bottom / 8))).size,
            past: Math.max(...boxes.map((b) => Math.max(b.right - room.right, room.left - b.left))),
          };
        });
      });
      expect(halves.length, cell).toBe(2);
      for (const half of halves) {
        expect(half.lines, `${cell}: one line`).toBe(1);
        expect(half.past, `${cell}: inside its cell`).toBeLessThanOrEqual(TOLERANCE);
      }
    }
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`tooltip at ${vp.name} size (${vp.width}x${vp.height})`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: vp.width, height: vp.height }); });

    test('every case: one width, nothing past the edge, opaque, short enough, no console error', async ({ page }) => {
      const errors = collectErrors(page);
      await openBench(page);

      const panels = await page.locator('section.case').evaluateAll((sections) => sections.map((sec) => {
        const tip = sec.querySelector('.block-overview-tooltip') as HTMLElement;
        const box = tip.getBoundingClientRect();
        let worst = 0;
        let culprit = '';
        for (const el of Array.from(tip.querySelectorAll('*'))) {
          const b = el.getBoundingClientRect();
          if (b.width === 0 && b.height === 0) { continue; }
          const past = Math.max(b.right - box.right, box.left - b.left);
          if (past > worst) { worst = past; culprit = `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`; }
        }
        return {
          id: ((sec as HTMLElement).dataset['testid'] ?? '').replace('bench-case-', ''),
          width: box.width,
          height: box.height,
          past: worst,
          culprit,
          background: getComputedStyle(tip).backgroundColor,
          failed: (tip.textContent ?? '').includes('Error while loading'),
        };
      }));

      expect(panels.length).toBe(CASE_COUNT);
      for (const p of panels) {
        expect(p.width, `${p.id}: panel width`).toBeCloseTo(panelWidth(vp.width), 0);
        expect(p.past, `${p.id}: ${p.culprit} reaches ${p.past}px past the panel edge`).toBeLessThanOrEqual(TOLERANCE);
        expect(p.background, `${p.id}: opaque background`).toMatch(/^rgb\(/);
        if (!NOT_A_REAL_TX.has(p.id)) {
          expect(p.height, `${p.id}: panel height`).toBeLessThanOrEqual(MAX_PANEL_HEIGHT);
        }
      }
      // Only the error state shows the load error; every captured transaction shows its artifacts.
      expect(panels.filter((p) => p.failed).map((p) => p.id)).toEqual(['state-error']);

      expect(unexplained(errors), 'no console error on the bench').toEqual([]);
    });

    test('an HTML inscription is shown whole: a square page, scaled down to the preview\'s height and centred', async ({ page }) => {
      await openBench(page);
      const pages = await page.locator('section.case iframe.html-page').evaluateAll((frames) => frames.map((f) => {
        const b = f.getBoundingClientRect();
        const box = (f.closest('.artifact-box') as HTMLElement).getBoundingClientRect();
        return {
          laidOut: [(f as HTMLElement).offsetWidth, (f as HTMLElement).offsetHeight],
          shown: [Math.round(b.width), Math.round(b.height)],
          offCentre: Math.abs((b.left + b.right) / 2 - (box.left + box.right) / 2),
          below: box.bottom - b.bottom,
        };
      }));
      expect(pages.length).toBeGreaterThan(0);
      for (const p of pages) {
        expect(p.laidOut).toEqual([400, 400]);
        expect(p.shown).toEqual([180, 180]);
        expect(p.offCentre).toBeLessThanOrEqual(1);
        // The panel ends with the page: the scaling leaves no empty space, and cuts nothing off.
        expect(p.below).toBeGreaterThanOrEqual(-0.5);
        expect(p.below).toBeLessThan(30);
      }
    });

    test('a long transfer shows three edicts and counts the rest', async ({ page }) => {
      await openBench(page);
      const edicts = page.getByTestId('bench-case-edicts-reserved-name');
      await expect(edicts.getByTestId('rune-edict')).toHaveCount(3);
      await expect(edicts.getByTestId('rune-edicts-more')).toHaveText('+ 10 more edicts');
      // The 27-letter reserved name wraps inside its cell.
      await expect(edicts.getByTestId('rune-edict').first()).toContainText('AAAAAAAAAAAAAAABDUSSSGDWRKP');
    });

    test('every case at nine cursor positions: inside the viewport, cursor uncovered', async ({ page }) => {
      // 9 placements of every case, each a router navigation the bench answers at once.
      test.setTimeout(900_000);
      const errors = collectErrors(page);
      await openBench(page);
      const ids = await page.locator('section.case').evaluateAll((s) => s.map((e) => ((e as HTMLElement).dataset['testid'] ?? '').replace('bench-case-', '')));

      const failures: string[] = [];
      for (const id of ids) {
        for (const at of PLACEMENTS) {
          // Focus and Enter: a placed panel may lie over the link, and a click would land on the panel.
          const link = page.getByTestId(`bench-case-${id}`).locator('.place-links a', { hasText: new RegExp(`^${at}$`) });
          await link.focus();
          await link.press('Enter');
          const placed = page.locator(`[data-testid="bench-placed"][data-case="${id}"][data-at="${at}"] .block-overview-tooltip`);
          await expect(placed).toBeVisible();
          // The ResizeObserver re-places the panel once its content has laid out: wait for two equal frames.
          const r = await placed.evaluate(async (tip) => {
            const read = () => { const b = tip.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(','); };
            const frame = () => new Promise((res) => requestAnimationFrame(() => res(null)));
            let last = read();
            for (let i = 0; i < 60; i++) {
              await frame(); await frame();
              const now = read();
              if (now === last) { break; }
              last = now;
            }
            const b = tip.getBoundingClientRect();
            const m = document.querySelector('[data-testid="bench-cursor"]')?.getBoundingClientRect();
            const cx = m ? m.left + m.width / 2 : NaN;
            const cy = m ? m.top + m.height / 2 : NaN;
            return {
              box: [b.left, b.top, b.right, b.bottom].map(Math.round),
              marked: !!m,
              inside: b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5,
              covers: cx > b.left && cx < b.right && cy > b.top && cy < b.bottom,
            };
          });
          if (!r.marked || !r.inside || r.covers) {
            failures.push(`${id} at ${at}: box ${r.box.join(',')}${r.inside ? '' : ' leaves the viewport'}${r.covers ? ' covers the cursor' : ''}`);
          }
        }
      }
      expect(failures).toEqual([]);
      expect(unexplained(errors), 'no console error while placing').toEqual([]);
    });
  });
}
