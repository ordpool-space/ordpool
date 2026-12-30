/**
 * The mempool cube field (Mempool3dComponent) in a real browser.
 *
 * Real:   the component, three.js, WebGL, the layout, the motion, the walk and its collision,
 *         the pointer picking, the filter colouring.
 * Faked:  the transactions. No websocket and no backend: the spec mounts /e2e/mempool-3d with a
 *         generated set (window.__mempool3dFixture) and pushes later sets through
 *         window.__mempool3dPush, the way a projected-block update arrives.
 */
import { expect, Page, test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { countPointerLockRequests, lockRequests } from '../bitmap/_shared/bitmap-3d-input';

interface Tx { txid: string; fee: number; vsize: number; value: number; rate?: number; flags?: string }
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
  standAt(txid: string, gap?: number): boolean;
}
type PointerEvt = { kind: 'hover' | 'click'; txid: string | null; pinned?: boolean; keyModifier?: boolean; position?: { x: number; y: number } };
type Win = {
  __mempool3d?: Hook & { hovered: string | null; faces: { cubes: Array<{ id: string; detailed: boolean; artifact: string | null; front: string | null }>; pages: Array<{ id: string; loaded: boolean }> }; screenPoint(txid: string): { x: number; y: number } | null; colorOf(txid: string): number[] | null };
  __mempool3dPush?: (txs: Tx[]) => void;
  __mempool3dFilter?: (flags: string, mode: 'and' | 'or') => void;
  __mempool3dLayout?: (a: 'block' | 'fee' | 'bitmap') => void;
  __mempool3dEvents?: PointerEvt[];
};

/** A 64-digit txid from a number, so the set is the same on every run. */
const txid = (n: number) => n.toString(16).padStart(8, '0').repeat(8);

/** A mempool-like set: mostly small transactions over a spread of fee rates, a few large ones. */
function mempoolSet(count: number): Tx[] {
  const txs: Tx[] = [];
  for (let i = 0; i < count; i++) {
    const vsize = i % 50 === 0 ? 20_000 : 140 + (i % 7) * 60;
    const rate = 1 + (i % 23) * 2.5;
    txs.push({ txid: txid(i + 1), fee: Math.round(vsize * rate), vsize, value: 0, rate, flags: '0' });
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

  for (const { label, width, height } of [{ label: 'desktop', width: 1280, height: 800 }, { label: 'phone', width: 390, height: 844 }]) {
    test(`says that it loads while its files are on their way, and stops once the field stands (${label})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      let arrive!: () => void;
      const arrived = new Promise<void>((resolve) => { arrive = resolve; });
      await page.route(/cube-world-parts_ts\.js$/, async (route) => { await arrived; await route.continue(); });
      const mounted = mount(page, mempoolSet(40));
      const note = page.getByTestId('mempool3d-loading');
      await expect(note).toHaveText('Loading the 3D view…');
      await expect(note).toHaveCSS('opacity', '1');
      await expect(note.locator('.skeleton-loader')).toBeInViewport({ ratio: 1 });
      arrive();
      expect(await mounted).toEqual([]);
      await expect(page.getByTestId('mempool-3d').locator('canvas').first()).toBeVisible();
      await expect(note).toHaveCount(0);
    });
  }

  test('draws the still field refined once the rain is over', async ({ page }) => {
    // The test browser draws in software and would start on the low tier, which draws no refined frame: the high tier is pinned.
    await page.addInitScript(() => localStorage.setItem('ordpool-cube-quality-preference', 'high'));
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
    // The update and the first look at it in one go: under load, separate
    // round trips can outlast the 800 ms lift-off this checks.
    const seen = await page.evaluate(async ([txsNext, ids]) => {
      const w = window as unknown as Win;
      w.__mempool3dPush?.(txsNext);
      // The update reaches the field with the next change detection, before the next frame.
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const h = w.__mempool3d as Hook;
      return { first: h.target(ids.first), start: h.pose(ids.first), before: h.target(ids.before), gone: h.target(ids.gone), cubes: h.cubes };
    }, [next, { first, before: beforeFirstSlot, gone }] as const);

    // The newcomer is headed for the first slot, and starts above the floor or out of sight.
    expect(seen.first).toMatchObject({ x: 0, z: 0 });
    const start = seen.start;
    expect(start !== null && (start.y > 0 || start.scale === 0), 'the new cube started on the floor').toBe(true);
    expect(seen.before).not.toMatchObject({ x: 0, z: 0 });
    // The gone one is still drawn while it lifts off, and no longer a target.
    expect(seen.gone).toBeNull();
    expect(seen.cubes).toBe(301);

    await settled(page);
    expect(await pose(page, first)).toMatchObject({ x: 0, y: 0, z: 0, scale: 1 });
    expect(await pose(page, gone)).toBeNull();
    expect((await hook(page))?.cubes).toBe(300);
  });
});

test.describe('mempool 3D update bursts', () => {
  test('updates that arrive while the cubes move become one move once they rest', async ({ page }) => {
    const txs = mempoolSet(300);
    await mount(page, txs);
    await settled(page);
    const a = { txid: 'aa'.repeat(32), fee: 90_000, vsize: 140, value: 0 };
    const b = { txid: 'bb'.repeat(32), fee: 95_000, vsize: 140, value: 0 };
    await push(page, [...txs, a]);
    // While the first update moves the cubes, a second arrives: it waits for the rest.
    await push(page, [...txs, a, b]);
    expect(await target(page, b.txid), 'the second update moved the cubes before the first came to rest').toBeNull();
    await settled(page);
    // At rest, the waiting update moves the field; once it rests again both cubes stand.
    await page.waitForFunction((id) => (window as unknown as Win).__mempool3d?.target(id) != null, b.txid, { polling: 100 });
    await settled(page);
    expect(await target(page, a.txid)).not.toBeNull();
    expect((await hook(page))?.cubes).toBe(302);
  });
});

test.describe('mempool 3D walk', () => {
  // Cubes of edge 4 fill rows of 21 across the 86-unit grid; 63 of them make
  // three full rows. The walk starts in front of the field's centre line,
  // which runs through the middle of the rows, looking into them.
  const blocks: Tx[] = Array.from({ length: 63 }, (_, i) => ({ txid: txid(i + 1), fee: 2000 * (70 - i), vsize: 2000, value: 0 }));

  test('walks forward and stops at the face of the cube in the way', async ({ page }) => {
    await mount(page, blocks);
    await settled(page);
    const field = (await hook(page))?.layout;
    expect(field).toEqual({ width: 86, depth: 12, count: 63 });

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
    // A held pointer lock sends every click to the canvas: a reader frees the
    // mouse with Esc before pressing the button, and no script can press that Esc.
    await countPointerLockRequests(page);
    await mount(page, blocks);
    await settled(page);
    const toggle = page.getByTestId('mempool3d-walk-toggle');
    await toggle.click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(await lockRequests(page), 'the walk did not ask for mouse look').toBe(1);
    await toggle.click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'orbit', undefined, { polling: 100 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const e = (await hook(page))?.extent ?? { x: 2, y: 2 };
    expect(Math.max(e.x, e.y)).toBeLessThanOrEqual(1);
  });

  test('the info panel on a desktop sits in the upper left of the view, clear of the way back', async ({ page }) => {
    await countPointerLockRequests(page);
    const errors = await mount(page, mempoolSet(200));
    await settled(page);
    const toggle = page.getByTestId('mempool3d-walk-toggle');
    await toggle.click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), txid(1))).toBe(true);
    const panel = page.getByTestId('walk-panel');
    await expect(panel).toHaveAttribute('data-txid', txid(1));
    const [p, stage, t] = await Promise.all([panel, page.getByTestId('mempool3d-host'), toggle].map((l) => l.boundingBox()));
    if (!p || !stage || !t) throw new Error('the panel, the stage or the toggle has no bounding box');
    expect(p.x).toBeGreaterThanOrEqual(stage.x);
    expect(p.y).toBeGreaterThanOrEqual(stage.y);
    expect(p.x + p.width, 'the panel covers the figure, which stands in the middle').toBeLessThan(stage.x + stage.width / 2);
    expect(p.y + p.height, 'the panel covers the way back').toBeLessThanOrEqual(t.y);
    await expect(panel).toContainText('Virtual size');
    await toggle.click();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('in a narrow window with a mouse, the panel keeps the transaction id clear of its label', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await countPointerLockRequests(page);
    const errors = await mount(page, mempoolSet(200));
    await settled(page);
    await page.getByTestId('mempool3d-walk-toggle').click();
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.state === 'walk', undefined, { polling: 100 });
    expect(await page.evaluate((id) => (window as unknown as Win).__mempool3d?.standAt(id), txid(1))).toBe(true);
    const panel = page.getByTestId('walk-panel');
    await expect(panel).toHaveAttribute('data-txid', txid(1));
    expect((await panel.boundingBox())?.width, 'the panel at its narrowest').toBe(240);
    const row = panel.getByTestId('tooltip-id-row');
    await expect(row.getByRole('link')).toHaveAttribute('href', `/tx/${txid(1)}`);
    const look = () => row.evaluate((el) => {
      const box = (node: Element) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        return text.getBoundingClientRect();
      };
      const [label, link, first, last] = [el.firstElementChild, el.querySelector('a'), el.querySelector('.first'), el.querySelector('.last-four')];
      if (!label || !link || !first || !last) throw new Error('the row has no label or no id');
      const room = el.getBoundingClientRect();
      const content = el.closest('[data-testid="walk-panel-content"]');
      return {
        gap: link.getBoundingClientRect().left - box(label).right,
        past: Math.max(box(last).right - room.right, room.left - box(label).left),
        beginning: first.getBoundingClientRect().width,
        end: last.textContent,
        sideways: content ? content.scrollWidth - content.clientWidth : null,
      };
    });
    // A wider font and a scrollbar that takes its 15px from the panel, as on Windows.
    for (const css of ['.id-row { letter-spacing: normal }', '.id-row { letter-spacing: 1px }', '.block-overview-tooltip.docked { padding-right: 30px }']) {
      const style = await page.addStyleTag({ content: css });
      const { gap, past, beginning, end, sideways } = await look();
      expect(gap, `the gap with "${css}"`).toBeGreaterThanOrEqual(19);
      expect(past, `inside the row with "${css}"`).toBeLessThanOrEqual(1);
      expect(beginning, `the id's beginning shows with "${css}"`).toBeGreaterThan(10);
      expect(end).toBe('00000001');
      expect(sideways, `nothing scrolls sideways with "${css}"`).toBe(0);
      await style.evaluate((el) => (el as Element).remove());
    }
    expect(errors).toEqual([]);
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

test.describe('mempool 3D pointer and filter', () => {
  // Three full rows of big cubes, so the pointer lands on one without pixel hunting.
  const big: Tx[] = Array.from({ length: 63 }, (_, i) => ({ txid: txid(i + 1), fee: 2000 * (70 - i), vsize: 2000, value: 0 }));
  const point = (page: Page, id: string) => page.evaluate((i) => (window as unknown as Win).__mempool3d?.screenPoint(i) ?? null, id);
  const events = (page: Page) => page.evaluate(() => (window as unknown as Win).__mempool3dEvents ?? []);

  test('hovering a cube reports its transaction where the pointer is, and leaving reports none', async ({ page }) => {
    await mount(page, big);
    await settled(page);
    const p = await point(page, big[0].txid);
    expect(p).not.toBeNull();
    if (!p) return;
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction((i) => (window as unknown as Win).__mempool3d?.hovered === i, big[0].txid, { polling: 100 });
    const last = (await events(page)).filter((e) => e.kind === 'hover').at(-1);
    expect(last).toMatchObject({ txid: big[0].txid, pinned: false });
    // The tooltip goes where the pointer is (the mouse lands on whole subpixels).
    expect(Math.abs((last?.position?.x ?? -9) - p.x)).toBeLessThan(0.5);
    expect(Math.abs((last?.position?.y ?? -9) - p.y)).toBeLessThan(0.5);

    await page.mouse.move(2, 2);
    await page.waitForFunction(() => (window as unknown as Win).__mempool3d?.hovered === null, undefined, { polling: 100 });
    expect((await events(page)).at(-1)).toMatchObject({ kind: 'hover', txid: null });
  });

  /** The full transaction, for the cube's faces and for the tooltip, which asks the backend itself. */
  const serveFullTx = async (page: Page, full: { txid: string }) => {
    await page.addInitScript(`window.__mempool3dFullTxs = ${JSON.stringify({ [full.txid]: full })};`);
    await page.route(`**/api/tx/${full.txid}`, (route) => route.fulfill({ json: full }));
  };

  test('resting on an HTML inscription\'s cube opens its live page on it, and leaving closes it', async ({ page }) => {
    // Mainnet transaction, captured from api.ordpool.space on 2026-12-28; its preview page is made up.
    const full = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../src/app/components/_ordpool/cube-world/fixtures/tx-html-inscription.json'), 'utf8'));
    const html: Tx = { txid: full.txid, fee: full.fee, vsize: 5455.75, value: 1330, rate: 1.2008797653958945, flags: '2883438457584107530' };
    const asked: string[] = [];
    await page.route('**/preview/**', (route) => {
      asked.push(new URL(route.request().url()).pathname);
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#00f000"></body>' });
    });
    await serveFullTx(page, full);
    await mount(page, [html, ...big]);
    await settled(page);
    const faces = () => page.evaluate(() => (window as unknown as Win).__mempool3d?.faces);
    // From the overview the cube is too small to be dressed by itself.
    expect((await faces())?.cubes.map((c) => c.id)).not.toContain(html.txid);
    expect((await faces())?.pages).toEqual([]);

    const p = await point(page, html.txid);
    expect(p).not.toBeNull();
    if (!p) return;
    await page.mouse.move(p.x, p.y);
    await expect.poll(async () => (await faces())?.pages, { timeout: 15_000 }).toEqual([{ id: html.txid, loaded: true }]);
    await expect(page.locator('.cube-pages iframe')).toHaveAttribute('src', `/preview/${html.txid}i0`);
    await expect(page.locator('.cube-pages iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    expect(asked).toContain(`/preview/${html.txid}i0`);

    await page.mouse.move(2, 2);
    await expect.poll(async () => (await faces())?.pages).toEqual([]);
    await expect(page.locator('.cube-pages iframe')).toHaveCount(0);
  });

  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    test(`a transaction our server does not hand out: the hover says so, asks nobody else, and the next hover shows it (${width} px)`, async ({ page }) => {
      const full = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../src/app/components/_ordpool/cube-world/fixtures/tx-html-inscription.json'), 'utf8'));
      const html: Tx = { txid: full.txid, fee: full.fee, vsize: 5455.75, value: 1330, rate: 1.2008797653958945, flags: '2883438457584107530' };
      let isDown = true;
      const answers: number[] = [];
      const foreign: string[] = [];
      page.on('request', (r) => {
        const { protocol, hostname, href } = new URL(r.url());
        if (/^https?:$/.test(protocol) && !['127.0.0.1', 'localhost'].includes(hostname)) { foreign.push(href); }
      });
      await page.route('**/preview/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#00f000"></body>' }));
      await page.route(`**/api/tx/${full.txid}`, (route) => {
        answers.push(isDown ? 500 : 200);
        return isDown ? route.fulfill({ status: 500, body: 'down' }) : route.fulfill({ json: full });
      });
      await page.setViewportSize({ width, height });
      await mount(page, [html, ...big]);
      await settled(page);
      const tip = page.locator('app-block-overview-tooltip');
      const hover = async () => {
        const p = await point(page, html.txid);
        if (!p) { throw new Error('the cube is not on the screen'); }
        await page.mouse.move(p.x, p.y);
      };

      await hover();
      await expect(tip.getByText('Error while loading.')).toBeVisible();
      await expect(tip.getByText('Loading...')).toHaveCount(0);
      await expect(tip.locator('app-digital-artifact-viewer')).toHaveCount(0);
      await page.screenshot({ path: `test-results/hover-error-${width}.png` });
      expect(foreign).toEqual([]);
      expect(answers).toEqual([500]);

      await page.mouse.move(2, 2);
      await expect(tip.getByText('Error while loading.')).toBeHidden();
      isDown = false;
      await hover();
      await expect(tip.locator('app-digital-artifact-viewer')).toBeVisible();
      await expect(tip.getByText('Error while loading.')).toHaveCount(0);
      expect(answers).toEqual([500, 200]);
      expect(foreign).toEqual([]);
    });
  }

  test('a cube too small to be dressed where it lands stays plain on its whole way down', async ({ page }) => {
    // In the overview this cube spans a little less than dresses a cube, but enough to keep faces it already has.
    const small: Tx[] = Array.from({ length: 72 }, (_, i) => ({ txid: txid(i + 1), fee: 2000 * (79 - i), vsize: 2000, value: 0 }));
    const large: Tx = { txid: txid(73), fee: 7000, vsize: 7000, value: 1330, rate: 1, flags: '0' };
    // The clock moves 5 ms with every frame, however fast the machine draws: the cubes to dress are chosen at the same, closely spaced points of the fall on every run.
    await page.addInitScript(() => {
      let clock = performance.now();
      performance.now = () => clock;
      const w = window as unknown as Win & { __dressed: string[]; __seenFalling: number };
      w.__dressed = [];
      w.__seenFalling = 0;
      const look = () => {
        clock += 5;
        const h = w.__mempool3d;
        if (h?.layout) {
          for (const c of h.faces.cubes) if (!w.__dressed.includes(c.id)) w.__dressed.push(c.id);
          if (h.moving) w.__seenFalling++;
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await mount(page, [large, ...small]);
    await settled(page);
    // The last choice of cubes comes a few frames after they rest.
    await page.evaluate(() => new Promise<void>((done) => { let n = 30; const f = () => (n-- ? requestAnimationFrame(f) : done()); f(); }));
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __dressed: string[]; __seenFalling: number };
      return { dressed: w.__dressed, falling: w.__seenFalling };
    });
    expect(seen.falling, 'the fall was not watched').toBeGreaterThan(0);
    expect(seen.dressed).toEqual([]);
  });

  test('resting on an image inscription\'s cube draws the image on it and opens no page on the cube', async ({ page }) => {
    const full = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../src/app/components/_ordpool/cube-world/fixtures/tx-inscription-with-runestone.json'), 'utf8'));
    const image: Tx = { txid: full.txid, fee: 12500, vsize: 5000, value: 1092, rate: 10, flags: '75519745047646068745' };
    // The tooltip shows the image by its preview page; the cube does not.
    await page.route('**/preview/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.route('**/content/**', (route) => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#ff0"/></svg>',
    }));
    await serveFullTx(page, full);
    await mount(page, [image, ...big]);
    await settled(page);
    const p = await point(page, image.txid);
    expect(p).not.toBeNull();
    if (!p) return;
    await page.mouse.move(p.x, p.y);
    const faces = () => page.evaluate(() => (window as unknown as Win).__mempool3d?.faces);
    await expect.poll(async () => (await faces())?.cubes.find((c) => c.id === image.txid), { timeout: 15_000 })
      .toMatchObject({ detailed: true, front: 'artifact', artifact: expect.stringMatching(/^image /) });
    // The page would open with the next choice of cubes, a few frames on.
    await page.evaluate(() => new Promise<void>((done) => { let n = 30; const f = () => (n-- ? requestAnimationFrame(f) : done()); f(); }));
    expect((await faces())?.pages).toEqual([]);
    await expect(page.locator('.cube-pages iframe')).toHaveCount(0);
  });

  test('a click on a cube opens its transaction, a drag across it does not', async ({ page }) => {
    await mount(page, big);
    await settled(page);
    // The cube in the middle of the field, where the view turns about: a
    // drag's turn moves it least.
    const mid = big[31];
    const p = await point(page, mid.txid);
    if (!p) throw new Error('cube not on screen');
    // A short drag that ends on the cube: only the distance tells it from a
    // click. Just past the click slop (6 px), so the turn it gives the view
    // leaves the cube under the pointer.
    await page.mouse.move(p.x - 8, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.up();
    expect(await page.evaluate(() => (window as unknown as Win).__mempool3d?.hovered), 'the drag did not end on the cube').toBe(mid.txid);
    expect((await events(page)).filter((e) => e.kind === 'click')).toEqual([]);

    const q = await point(page, mid.txid);
    if (!q) throw new Error('cube not on screen');
    await page.mouse.click(q.x, q.y);
    await expect.poll(async () => (await events(page)).filter((e) => e.kind === 'click')).toEqual([
      expect.objectContaining({ txid: mid.txid, keyModifier: false }),
    ]);
  });

  test('the hover follows the view turning under a still pointer', async ({ page }) => {
    await mount(page, big);
    await settled(page);
    const p = await point(page, big[2].txid);
    if (!p) throw new Error('cube not on screen');
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction((i) => (window as unknown as Win).__mempool3d?.hovered === i, big[2].txid, { polling: 100 });
    // Zooming out with the wheel turns nothing under the mouse but moves the
    // field away from it: the cube under the pointer changes.
    await page.mouse.wheel(0, 1500);
    await page.waitForFunction((i) => (window as unknown as Win).__mempool3d?.hovered !== i, big[2].txid, { polling: 100, timeout: 5000 });
  });

  test('the filter greys out the transactions it does not match, and lets them go again', async ({ page }) => {
    const insc = '4';
    const txs: Tx[] = [{ ...big[0], flags: insc }, big[1]];
    await mount(page, txs);
    await settled(page);
    const color = (id: string) => page.evaluate((i) => (window as unknown as Win).__mempool3d?.colorOf(i) ?? null, id);
    const before = { match: await color(txs[0].txid), other: await color(txs[1].txid) };
    await page.evaluate((f) => (window as unknown as Win).__mempool3dFilter?.(f, 'or'), insc);
    await expect.poll(() => color(txs[1].txid)).not.toEqual(before.other);
    expect(await color(txs[0].txid)).toEqual(before.match);
    await page.evaluate(() => (window as unknown as Win).__mempool3dFilter?.('0', 'or'));
    await expect.poll(() => color(txs[1].txid)).toEqual(before.other);
  });
});

test.describe('mempool 3D layout', () => {
  // Block order puts the cheap first transaction top left; fee order the dear last one.
  const set: Tx[] = [
    { txid: txid(1), fee: 200, vsize: 200, value: 1_000 },
    { txid: txid(2), fee: 2_000, vsize: 200, value: 1_000 },
    { txid: txid(3), fee: 20_000, vsize: 200, value: 5_000_000_000 },
  ];

  test('moves the cubes when the reader changes the layout', async ({ page }) => {
    await mount(page, set);
    await settled(page);
    expect(await target(page, set[2].txid)).toEqual({ x: 0, z: 0, size: 1 });
    await page.evaluate(() => (window as unknown as Win).__mempool3dLayout?.('block'));
    await expect.poll(() => target(page, set[0].txid)).toEqual({ x: 0, z: 0, size: 1 });
    expect(await target(page, set[2].txid)).toEqual({ x: 2, z: 0, size: 1 });
  });
});

test.describe('mempool 3D quality', () => {
  test('?fps shows the frame rate, the rung and its tier over the field', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(`window.__mempool3dFixture = ${JSON.stringify({ transactions: mempoolSet(200) })};`);
    // A pinned tier: the meter names it.
    await page.addInitScript(() => localStorage.setItem('ordpool-cube-quality-preference', 'medium'));
    await page.goto('/e2e/mempool-3d?fps');
    await expect(page.getByTestId('cube-fps')).toHaveText(/^\d+ fps \| rung 3 \(medium\) \| [\d.]+x \| pinned$/);
    expect(errors).toEqual([]);
  });

  test('without ?fps there is no meter', async ({ page }) => {
    await mount(page, mempoolSet(50));
    await expect(page.getByTestId('cube-fps')).toHaveCount(0);
  });
});
