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
 *         info panel tells about the cube in front or the tapped one, clear of every control, and
 *         neither steering nor looking around chooses a cube.
 */
import { CDPSession, expect, Page, test } from '@playwright/test';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import runeMint from '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-mint.json';
import runeEtching from '../../../src/app/components/_ordpool/cube-world/fixtures/tx-rune-etching.json';

interface Tx { txid: string; fee: number; vsize: number; value: number }
interface Hook {
  state: 'orbit' | 'fly-in' | 'walk' | 'fly-out';
  layout: unknown;
  pos: [number, number, number];
  vel: [number, number, number];
  onFloor: boolean;
  joy: { fwd: number; right: number };
  look: { x: number; y: number };
  camRot: [number, number, number];
  quality: { rung: number; look: { pixelRatio: number; refined: boolean }; auto: boolean };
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
    return { txid: txid(i + 1), fee: Math.round(vsize * (1 + (i % 23) * 2.5)), vsize, value: 10_000 };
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
    const { quality } = await debug(page);
    expect(quality.auto).toBe(true);
    expect(quality.rung).toBe(7);
    expect(quality.look.pixelRatio).toBe(1);
    expect(quality.look.refined).toBe(false);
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
    test(`the cube in front opens the panel, clear of the sticks, the jump button and the way back (${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await startWalk(page);
      await standAt(page, BIG);
      await expect(panel(page)).toHaveAttribute('data-txid', BIG);
      expect((await target(page))?.tapped).toBe(false);
      await expect(page.getByTestId('walk-panel-title')).toHaveText('Transaction');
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
    await standAt(page, BIG, 5);
    // The picture has to show the new place before a finger can point at it.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const [x, y] = await centreOf(page, 'app-mempool-3d .mempool3d-host');
    await tapAt(await page.context().newCDPSession(page), x, y - 40);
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
    // Nothing is left for the next walk to start with.
    expect(await target(page)).toEqual({ id: null, tapped: false });
  });
});

test('a rune mint in the mempool: name, symbol and amount, as an attempt, asked for once', async ({ page }) => {
  const set = blockSet(400);
  // As large as the set's largest, so its cube carries faces and loads the transaction for them as well.
  const mint = { ...set[0], txid: runeMint.txid, fee: runeMint.fee, flags: String(OrdpoolTransactionFlags.ordpool_rune | OrdpoolTransactionFlags.ordpool_rune_mint) };
  const full = { ...runeMint, status: { confirmed: false } };
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: [...set.slice(1), mint] })};
    window.__asked = [];
    window.__mempool3dFullTxs = new Proxy({ '${mint.txid}': ${JSON.stringify(full)} }, { get(t, k) { window.__asked.push(k); return t[k]; } });`);
  // ord's entry of UNCOMMON•GOODS, as our ord instance answered on 2026-12-25.
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('**/rune/1:0', (r) => r.fulfill({ headers: cors, contentType: 'application/json', body: '{"entry":{"block":1,"burned":24214,"divisibility":0,"etching":"0000000000000000000000000000000000000000000000000000000000000000","mints":186698439,"number":0,"premine":0,"spaced_rune":"UNCOMMON•GOODS","symbol":"⧉","terms":{"amount":1,"cap":340282366920938463463374607431768211455,"height":[840000,1050000],"offset":[null,null]},"timestamp":0,"turbo":true},"id":"1:0","mintable":true,"parent":null}' }));
  await page.route('**/blockheight', (r) => r.fulfill({ headers: cors, contentType: 'application/json', body: '981559' }));
  await page.goto('/e2e/mempool-3d');
  await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  await startWalk(page);
  for (let round = 0; round < 2; round++) {
    expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), mint.txid)).toBe(true);
    await expect(page.getByTestId('walk-panel-name')).toHaveText('UNCOMMON•GOODS');
    await expect(page.getByTestId('walk-panel-title')).toHaveText('Rune mint attempt');
    await expect(page.getByTestId('walk-panel-line')).toHaveText('Will mint 1\u00a0⧉ once the transaction confirms in a block before 1050000.');
    await expect(page.getByTestId('walk-panel-picture')).toHaveText('⧉');
    // The cube's own faces draw from the same transaction.
    await page.waitForFunction((id) => (window as unknown as Win).__mempool3d?.faces.cubes.some((c) => c.id === id && c.detailed), mint.txid, { polling: 100 });
    // Off to another cube, then back.
    expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), txid(41))).toBe(true);
    await expect(page.getByTestId('walk-panel')).toHaveAttribute('data-txid', txid(41));
  }
  const asked = await page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);
  expect(asked.filter((id) => id === mint.txid)).toHaveLength(1);
});

test('an inscription beside a rune etching: the panel names the rune', async ({ page }) => {
  const set = blockSet(400);
  const both = { ...set[0], txid: runeEtching.txid, fee: runeEtching.fee, flags: String(OrdpoolTransactionFlags.ordpool_inscription | OrdpoolTransactionFlags.ordpool_rune | OrdpoolTransactionFlags.ordpool_rune_etch) };
  const full = { ...runeEtching, status: { confirmed: false } };
  await page.route('**/blockheight', (r) => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '981559' }));
  await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: [...set.slice(1), both] })};
    window.__mempool3dFullTxs = ${JSON.stringify({ [both.txid]: full })};`);
  await page.goto('/e2e/mempool-3d');
  await page.addStyleTag({ content: '.e2e-host { width: 100% !important; }' });
  await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.layout != null, undefined, { polling: 100 });
  await startWalk(page);
  expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), both.txid)).toBe(true);
  await expect(page.getByTestId('walk-panel-title')).toHaveText('Inscription');
  await expect(page.getByTestId('walk-panel-row').last()).toHaveText('Also carries Rune etching: DOG•GO•TO•THE•MOON');
});
