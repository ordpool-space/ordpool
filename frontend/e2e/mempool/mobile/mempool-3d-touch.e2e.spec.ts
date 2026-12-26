/**
 * The block's cube field on a phone (Pixel 7 emulation: touch, 412 px wide, 2.625 device pixels).
 *
 * Real:   the component, three.js, the walk and its overlay, nipplejs; touches are real touch
 *         sequences through CDP Input.dispatchTouchEvent, taps through Playwright's touchscreen.
 * Faked:  the transactions (window.__mempool3dFixture, a generated set), and their full form for
 *         the faces (the e2e mount point's stand-in).
 * Proves: a reader with only a touch screen can walk the field: a tap starts the walk, the sticks
 *         appear, the left stick walks forward, the right stick turns the view, the jump button
 *         jumps, a tap leads back to the view; and a phone starts on the low quality tier. The
 *         transaction tooltip tells about the cube in front or the tapped one, clear of every control, and
 *         neither steering nor looking around chooses a cube. The walk takes the whole screen and
 *         gives it back, by the browser and, as on an iPhone, pinned by hand; upright and lying,
 *         the longest panel covers no control.
 */
import { CDPSession, expect, Page, test } from '@playwright/test';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import runeMint from '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-mint.json';
import runeMintSssss from '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-mint-sssss.json';
import runeTransfer from '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-transfer.json';

interface Tx { txid: string; fee: number; vsize: number; value: number; rate: number; flags: string }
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
  panelTarget: { id: string | null; tapped: boolean };
  standAt(txid: string, gap?: number): boolean;
  setKey(code: string, down: boolean): void;
  faces: { cubes: { id: string; detailed: boolean }[] };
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
    const rate = 1 + (i % 23) * 2.5;
    return { txid: txid(i + 1), fee: Math.round(vsize * rate), vsize, value: 10_000, rate, flags: '0' };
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

/**
 * A tap of 80 ms by the touches' own clock. Playwright's tap waits for the page
 * between finger down and up, and on a page drawn in software that wait alone
 * can be longer than a tap lasts.
 */
async function tapAt(cdp: CDPSession, x: number, y: number): Promise<void> {
  const at = Date.now() / 1000;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }], timestamp: at });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: at + 0.08 });
}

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

/** How the stage stands on the screen: the browser's fullscreen, pinned by hand, or in its place on the page. */
const stage = (page: Page) => page.evaluate(() => {
  const host = document.querySelector('[data-testid="cube-stage"]') as HTMLElement;
  const b = (document.querySelector('app-mempool-3d .mempool3d-host') as HTMLElement).getBoundingClientRect();
  return {
    browser: document.fullscreenElement === host,
    // The browser's own fullscreen is `position: fixed` as well.
    pinned: document.fullscreenElement === null && getComputedStyle(host).position === 'fixed',
    fills: Math.round(b.left) === 0 && Math.round(b.top) === 0 && Math.round(b.width) === innerWidth && Math.round(b.height) === innerHeight,
    scrolls: getComputedStyle(document.body).overflowY !== 'hidden',
  };
});
const BROWSER = { browser: true, pinned: false, fills: true, scrolls: true };
const PINNED = { browser: false, pinned: true, fills: true, scrolls: false };
const ON_PAGE = { browser: false, pinned: false, fills: false, scrolls: true };

/** Mid-walk, back to the stage's place on the page. */
async function leaveFullscreen(page: Page): Promise<void> {
  await expect.poll(() => stage(page)).toEqual(BROWSER);
  await page.getByTestId('mempool3d-fullscreen-toggle').tap();
  await expect.poll(() => stage(page)).toEqual(ON_PAGE);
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

  // ---- the info panel ------------------------------------------------------

  const panel = (page: Page) => page.getByTestId('walk-panel');
  const target = (page: Page) => page.evaluate(() => (window as unknown as Win).__mempool3d?.panelTarget);
  const standAt = async (page: Page, id: string, gap?: number) =>
    expect(await page.evaluate(([i, g]) => (window as unknown as Win).__mempool3d?.standAt(i as string, g as number | undefined), [id, gap] as const)).toBe(true);
  /** The first transaction of the set is one of its largest: from a few units away its cube fills the middle of the view. */
  const BIG = txid(1);

  for (const width of [412, 360]) {
    test(`on the page the cube in front opens the panel below the stage, clear of the sticks, the jump button and the way back (${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await startWalk(page);
      await leaveFullscreen(page);
      await standAt(page, BIG);
      await expect(panel(page)).toHaveAttribute('data-txid', BIG);
      expect((await target(page))?.tapped).toBe(false);
      await expect(page.getByTestId('walk-panel-content')).toContainText('Virtual size');
      const rect = async (selector: string) => {
        const b = await page.locator(selector).boundingBox();
        if (!b) throw new Error(`${selector} has no bounding box`);
        return b;
      };
      const p = await rect('[data-testid="walk-panel"]');
      for (const control of [LEFT, RIGHT, JUMP, '[data-testid="mempool3d-walk-toggle"]']) {
        const c = await rect(control);
        expect(c.y + c.height, `${control} is covered by the panel`).toBeLessThanOrEqual(p.y + 0.5);
      }
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x + p.width).toBeLessThanOrEqual(width + 0.5);
    });
  }

  test('a tap chooses a cube from afar, and the button on the panel opens its transaction', async ({ page }) => {
    await startWalk(page);
    await expect.poll(() => stage(page)).toEqual(BROWSER);
    await standAt(page, BIG, 5);
    // The picture has to show the new place before a finger can point at it.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // The cube's lower edge is above the middle of the screen: point at its face, a quarter down.
    const [x, y] = await centreOf(page, 'app-mempool-3d .mempool3d-host');
    await tapAt(await page.context().newCDPSession(page), x, y / 2);
    await expect(panel(page)).toHaveAttribute('data-txid', BIG);
    expect(await target(page)).toEqual({ id: BIG, tapped: true });
    await page.getByTestId('walk-panel-open').tap();
    const events = await page.evaluate(() => (window as unknown as { __mempool3dEvents: { kind: string; txid: string }[] }).__mempool3dEvents);
    expect(events.filter((e) => e.kind === 'click')).toEqual([{ kind: 'click', txid: BIG, keyModifier: false }]);
  });

  test('a tap in a stick zone chooses too, a tap on the move stick, steering and looking do not', async ({ page }) => {
    await startWalk(page);
    // Far enough from the cube that only a tap can choose it, looking up so that it fills the lower half too.
    await standAt(page, BIG, 3);
    const look = (down: boolean) => page.evaluate((d) => (window as unknown as Win).__mempool3d?.setKey('ArrowUp', d), down);
    await look(true);
    await page.waitForFunction(() => ((window as unknown as Win).__mempool3d?.camRot[0] ?? 0) > 0.34, undefined, { polling: 'raf' });
    await look(false);
    const cdp = await page.context().newCDPSession(page);
    const left = await centreOf(page, LEFT);
    const right = await centreOf(page, RIGHT);
    // The cube's lower edge is level with the stick's middle, so both taps go to its upper half.
    const height = left[1] - 30;
    await tapAt(cdp, left[0], height);
    expect((await target(page))?.tapped, 'a tap on the move stick chose a cube').toBe(false);
    await drag(cdp, left, [left[0], left[1] + STICK_PX]);
    await release(cdp);
    expect((await target(page))?.tapped, 'steering chose a cube').toBe(false);
    await drag(cdp, right, [right[0], right[1] - STICK_PX]);
    await release(cdp);
    expect((await target(page))?.tapped, 'looking around chose a cube').toBe(false);
    // The move stick's height, on the other side and beside the jump button: here the same tap chooses.
    const [middle] = await centreOf(page, 'app-mempool-3d .mempool3d-host');
    await tapAt(cdp, middle + 20, height);
    expect(await target(page)).toEqual({ id: BIG, tapped: true });
  });

  test('the panel goes with the walk', async ({ page }) => {
    await startWalk(page);
    await standAt(page, BIG);
    await expect(panel(page)).toBeVisible();
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => stage(page)).toEqual(ON_PAGE);
    // Nothing is left for the next walk to start with.
    expect(await target(page)).toEqual({ id: null, tapped: false });
  });
});

const CORS = { 'access-control-allow-origin': '*' };
/** ord's entry of SSSSS•BTC•SSSSS, as our ord instance answered on 2026-12-25. */
const SSSSS = '{"entry":{"block":840289,"burned":4199986,"divisibility":3,"etching":"41ebbd1a59fa7ea04db26c56c75990407a1bd0e371932d4e9893a16cacbc1569","mints":74766,"number":6606,"premine":1999999999999,"spaced_rune":"SSSSS•BTC•SSSSS","symbol":"𓋡","terms":{"amount":299999,"cap":500000,"height":[null,null],"offset":[null,null]},"timestamp":1713754938,"turbo":false},"id":"840289:2103","mintable":true,"parent":null}';

/** The field with `full`, still unconfirmed, as its largest cube; the tooltip and the faces both load it. */
async function openWith(page: Page, full: { txid: string; fee: number }, flags: bigint): Promise<void> {
  const set = blockSet(400);
  const waiting = { ...full, status: { confirmed: false } };
  await page.route('**/api/tx/*', (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop() as string;
    return id === full.txid ? r.fulfill({ headers: CORS, json: waiting }) : r.fulfill({ status: 404, headers: CORS, body: '' });
  });
  await page.route('**/blockheight', (r) => r.fulfill({ headers: CORS, contentType: 'application/json', body: '981559' }));
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: [...set.slice(1), { ...set[0], txid: full.txid, fee: full.fee, flags: String(flags) }] })};
    window.__mempool3dFullTxs = ${JSON.stringify({ [full.txid]: waiting })};`);
  await page.goto('/e2e/mempool-3d');
  await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  await startWalk(page);
}
const goTo = async (page: Page, id: string) => {
  expect(await page.evaluate((i) => (window as unknown as Win).__mempool3d?.standAt(i), id)).toBe(true);
  await expect(page.getByTestId('walk-panel')).toHaveAttribute('data-txid', id);
};
const MINT = OrdpoolTransactionFlags.ordpool_rune | OrdpoolTransactionFlags.ordpool_rune_mint;

test('UNCOMMON•GOODS shows its symbol without an answer from ord, and the next cube shows nothing of it', async ({ page }) => {
  await page.route('**/rune/*', (r) => r.abort());
  await openWith(page, runeMint, MINT);
  const content = page.getByTestId('walk-panel-content');
  for (let round = 0; round < 2; round++) {
    await goTo(page, runeMint.txid);
    await expect(content.locator('.artifact-box')).toContainText('1 ⧉ UNCOMMON•GOODS');
    await goTo(page, txid(41));
    await expect(content).not.toContainText('GOODS');
    await expect(content).toContainText('Virtual size');
  }
});

test('any other rune shows the symbol ord names', async ({ page }) => {
  await page.route('**/rune/840289:2103', (r) => r.fulfill({ headers: CORS, contentType: 'application/json', body: SSSSS }));
  await openWith(page, runeMintSssss, MINT);
  await goTo(page, runeMintSssss.txid);
  await expect(page.getByTestId('walk-panel-content').locator('.artifact-box')).toContainText(/𓋡\s+SSSSS•BTC•SSSSS/);
});

test.describe('the cube field in fullscreen on a phone', () => {
  // The tooltip at its longest: a rune with the longest name there is, moved by edicts.
  const NAME = 'AAAAAAAAAAAAAAABDURLAILOUOB';
  const set = blockSet(400);
  const transfer = { ...set[0], txid: runeTransfer.txid, fee: runeTransfer.fee, flags: String(OrdpoolTransactionFlags.ordpool_rune) };

  const open = async (page: Page, size: { width: number; height: number }) => {
    const cors = { 'access-control-allow-origin': '*' };
    await page.setViewportSize(size);
    await page.route('**/blockheight', (r) => r.fulfill({ headers: cors, contentType: 'application/json', body: '981559' }));
    await page.route('**/api/tx/*', (r) => r.fulfill({ headers: cors, json: runeTransfer }));
    await page.route('**/rune/*', (r) => r.fulfill({ headers: cors, contentType: 'application/json', body: SSSSS.replace('SSSSS•BTC•SSSSS', NAME) }));
    await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: [...set.slice(1), transfer] })};
      window.__mempool3dFullTxs = ${JSON.stringify({ [transfer.txid]: runeTransfer })};`);
    await page.goto('/e2e/mempool-3d');
    await page.addStyleTag({ content: '.e2e-host { max-width: 100vw; }' });
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  };
  const withoutApi = (page: Page) => page.addInitScript(() => { delete (Element.prototype as unknown as Record<string, unknown>).requestFullscreen; });

  for (const size of [{ width: 390, height: 844 }, { width: 360, height: 640 }, { width: 844, height: 390 }, { width: 667, height: 375 }]) {
    test(`the longest panel covers neither the stick, the jump button nor the way back (${size.width}x${size.height})`, async ({ page }) => {
      await open(page, size);
      await startWalk(page);
      await expect.poll(() => stage(page)).toEqual(BROWSER);
      expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), transfer.txid)).toBe(true);
      await expect(page.getByTestId('walk-panel-content')).toContainText(NAME);
      const boxes = await page.evaluate(() => {
        const box = (e: Element | null | undefined) => { const b = (e as Element).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
        const zone = box(document.querySelector('app-mempool-3d .touch-joy-zone-left'));
        const x = (zone.l + zone.r) / 2, y = (zone.t + zone.b) / 2;
        return {
          panel: box(document.querySelector('[data-testid="walk-panel"]')),
          // The move stick is a circle of 60 px in the middle of its zone.
          stick: { l: x - 60, t: y - 60, r: x + 60, b: y + 60 },
          jump: box(document.querySelector('app-mempool-3d .touch-jump')),
          back: box(document.querySelector('[data-testid="mempool3d-walk-toggle"]')),
          leave: box(document.querySelector('[data-testid="mempool3d-fullscreen-toggle"]')),
        };
      });
      const { panel, ...controls } = boxes;
      for (const [name, c] of Object.entries(controls)) {
        expect(c.l < panel.r && c.r > panel.l && c.t < panel.b && c.b > panel.t, `the panel covers ${name}: ${JSON.stringify(boxes)}`).toBe(false);
      }
      expect([panel.l >= 0, panel.t >= 0, panel.r <= size.width, panel.b <= size.height], `the panel is on the screen: ${JSON.stringify(panel)}`).toEqual([true, true, true, true]);
      // The figure, and the cube it faces, stand in the stage's middle: upright the panel ends above them, lying it stands beside them.
      const upright = size.height > size.width;
      expect(upright ? panel.b : size.width - panel.l, 'the panel covers the figure').toBeLessThan(upright ? size.height * 0.5 : size.width / 2);
      // The way to the transaction shows without scrolling, however little room there is.
      const button = await page.getByTestId('walk-panel-open').boundingBox();
      expect((button?.y ?? Infinity) + (button?.height ?? 0)).toBeLessThanOrEqual(panel.b);
    });
  }

  test('"Back to the view" ends the fullscreen the walk began, not one the reader chose', async ({ page }) => {
    await open(page, { width: 390, height: 844 });
    const toggle = page.getByTestId('mempool3d-fullscreen-toggle');
    const orbit = () => page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
    await startWalk(page);
    await expect.poll(() => stage(page)).toEqual(BROWSER);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await expect.poll(() => stage(page)).toEqual(ON_PAGE);
    await orbit();
    await toggle.tap();
    await expect.poll(() => stage(page)).toEqual(BROWSER);
    await expect(toggle).toHaveAttribute('aria-label', 'Exit fullscreen');
    await startWalk(page);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await orbit();
    expect(await stage(page)).toEqual(BROWSER);
    await toggle.tap();
    await expect.poll(() => stage(page)).toEqual(ON_PAGE);
  });

  for (const api of [true, false]) {
    test(`after a walk in fullscreen the field fills its place on the page as before (${api ? 'browser' : 'pinned by hand'})`, async ({ page }) => {
      if (!api) await withoutApi(page);
      await open(page, { width: 390, height: 844 });
      const extent = () => page.evaluate(() => (window as unknown as { __mempool3d: { sceneExtentNdc: { x: number; y: number } } }).__mempool3d.sceneExtentNdc).then(({ x, y }) => [x, y].map((v) => Math.round(v * 50) / 50));
      const before = await extent();
      await startWalk(page);
      await expect.poll(() => stage(page)).toEqual(api ? BROWSER : PINNED);
      await page.getByTestId('mempool3d-walk-toggle').tap();
      await expect.poll(() => stage(page)).toEqual(ON_PAGE);
      await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
      await expect.poll(extent).toEqual(before);
    });
  }

  test('"Open transaction" ends the fullscreen', async ({ page }) => {
    await open(page, { width: 390, height: 844 });
    await startWalk(page);
    expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), transfer.txid)).toBe(true);
    await expect.poll(() => stage(page)).toEqual(BROWSER);
    await page.getByTestId('walk-panel-open').tap();
    await expect.poll(() => stage(page)).toEqual(ON_PAGE);
    const events = await page.evaluate(() => (window as unknown as { __mempool3dEvents: { kind: string; txid: string }[] }).__mempool3dEvents);
    expect(events.filter((e) => e.kind === 'click').map((e) => e.txid)).toEqual([transfer.txid]);
  });

  test('without the Fullscreen API (iPhone) the walk pins the stage; Escape and the way back give the page its scrolling back', async ({ page }) => {
    await withoutApi(page);
    await open(page, { width: 390, height: 844 });
    await startWalk(page);
    expect(await stage(page)).toEqual(PINNED);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => stage(page)).toEqual(PINNED);
    await page.keyboard.press('Escape');
    expect(await stage(page)).toEqual(ON_PAGE);
    await page.getByTestId('mempool3d-fullscreen-toggle').tap();
    expect(await stage(page)).toEqual(PINNED);
    await page.getByTestId('mempool3d-fullscreen-toggle').tap();
    await page.getByTestId('mempool3d-walk-toggle').tap();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
    await startWalk(page);
    expect(await stage(page)).toEqual(PINNED);
    await page.getByTestId('mempool3d-walk-toggle').tap();
    expect(await stage(page)).toEqual(ON_PAGE);
  });
});
