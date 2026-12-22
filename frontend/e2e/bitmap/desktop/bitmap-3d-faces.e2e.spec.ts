/**
 * What the bitmap's cubes show of their transactions: the faces and the cat
 * up close, the images from afar.
 *
 * Real:   the renderer, three.js, WebGL, the faces, the parser, and four mainnet transactions
 *         (cube-world/fixtures) with their entries of the block summary, captured from
 *         api.ordpool.space on 2026-12-22.
 * Faked:  the block they stand in, filled up with made-up payments, and the image route.
 */
import { expect, Page, test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

import { madeUpTransactions, waitForState } from '../_shared/bitmap-3d-debug';

const INSCRIPTION = { txid: 'c4378d80eab42b3a33cb0c40c5a769853002b92d626d0256f67cb1afc20b2616', fee: 12500, vsize: 1249.25, value: 1092, rate: 10, flags: '75519745047646068745' };
const CAT = { txid: '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892', fee: 40834, vsize: 176.25, value: 593592, rate: 230.70056497175142, flags: '36894052196884170761' };
const LABITBU = { txid: '5a15dabc8f0c1656ccd07bd2739f683b4c562fb66487329a41f959c38f0cf7d3', fee: 3600, vsize: 1152.75, value: 1400, rate: 3.1222896790980053, flags: '18023194602520585' };
const GENESIS = { txid: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b', fee: 0, vsize: 204, value: 5000000000, rate: 0, flags: '262' };

type Tx = typeof CAT;
interface Hook {
  faces: { cubes: Array<{ id: string; detailed: boolean; artifact: string | null; front: 'artifact' | 'flow' | null; cat: boolean }>; cats: number; pages: Array<{ id: string; loaded: boolean }> };
  images: { loaded: number; shown: number; wanted: number };
  viewCube(txid: string, dir?: [number, number, number], k?: number, fov?: number): boolean;
}
type Win = { __bitmap3d?: Hook };

const full = (file: string) => JSON.parse(fs.readFileSync(
  path.resolve(__dirname, `../../../src/app/components/_ordpool/cube-world/fixtures/${file}.json`), 'utf8'));
const FULL = Object.fromEntries(
  ['tx-inscription-with-runestone', 'tx-genesis-cat', 'tx-labitbu', 'tx-genesis-coinbase'].map(full).map((t) => [t.txid, t]));

/** The bitmap protocol's size for a value (parser-protocols mapping BMP-01). */
const size = (value: number) => Math.max(1, Math.ceil(Math.log10(value)) - 5);

/** Opens the scene on `sizes`, with `transactions` behind them, once the intro is over. */
async function mount(page: Page, height: number, sizes: number[], transactions: Tx[]): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(`window.__bitmap3dFixture = ${JSON.stringify({ sizes })};
    window.__bitmap3dBlock = ${JSON.stringify({ height, transactions, full: FULL })};`);
  await page.goto('/e2e/bitmap-3d');
  await waitForState(page, 'orbit');
}
const block = (...real: Tx[]): Tx[] => [...real, ...madeUpTransactions(Array.from({ length: 40 }, (_, i) => 1 + (i % 3)))];
const sizesOf = (txs: Tx[]) => txs.map((t) => size(t.value));

const lookAt = (page: Page, id: string) => page.evaluate((i) => (window as unknown as Win).__bitmap3d?.viewCube(i), id);
/** What the cube `id` shows, polled: the loading and the drawing take frames. */
const shows = (page: Page, id: string) => expect.poll(() => page.evaluate(
  (i) => (window as unknown as Win).__bitmap3d?.faces.cubes.find((c) => c.id === i) ?? null, id), { timeout: 15_000 });

test.describe('bitmap 3D cube faces', () => {
  test.beforeEach(async ({ page }) => {
    // One yellow pixel for every inscription asked for as an image.
    await page.route('**/content/**', (route) => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#ff0"/></svg>',
    }));
  });

  test('up close, a cube shows its transaction\'s artifact, and a minted cat stands on it', async ({ page }) => {
    const txs = block(INSCRIPTION, CAT, LABITBU);
    await mount(page, 980_455, sizesOf(txs), txs);

    expect(await lookAt(page, CAT.txid)).toBe(true);
    await shows(page, CAT.txid).toMatchObject({ detailed: true, cat: true, artifact: expect.stringMatching(/^image /), front: 'artifact' });
  });

  for (const [height, artifact] of [[908_072, expect.stringMatching(/^image /)], [980_455, null]] as const) {
    test(`a Labitbu shows on its cube only in the blocks of its mint: at ${height} ${artifact ? 'it does' : 'the flow stands there'}`, async ({ page }) => {
      const txs = block(LABITBU);
      await mount(page, height, sizesOf(txs), txs);

      expect(await lookAt(page, LABITBU.txid)).toBe(true);
      await shows(page, LABITBU.txid).toMatchObject({ detailed: true, cat: false, artifact, front: artifact ? 'artifact' : 'flow' });
    });
  }

  test('every cube with an image shows it from afar, without a close look', async ({ page }) => {
    const txs = block(INSCRIPTION, CAT, LABITBU);
    await mount(page, 980_455, sizesOf(txs), txs);

    // Of the three, only the inscription is an image a content route serves.
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).__bitmap3d?.images), { timeout: 15_000 })
      .toMatchObject({ wanted: 1, loaded: 1, shown: 1 });
  });

  test('the genesis block\'s one cube is a newspaper', async ({ page }) => {
    await mount(page, 0, [size(GENESIS.value)], [GENESIS]);

    expect(await lookAt(page, GENESIS.txid)).toBe(true);
    await shows(page, GENESIS.txid).toMatchObject({ detailed: true, artifact: expect.stringMatching(/^newspaper /) });
  });

  test('transactions that do not match the squares one to one are not shown on them', async ({ page }) => {
    const txs = block(CAT);
    await mount(page, 980_455, [...sizesOf(txs), 1], txs);

    expect(await lookAt(page, CAT.txid)).toBe(false);
    expect(await page.evaluate(() => (window as unknown as Win).__bitmap3d?.faces)).toEqual({ cubes: [], cats: 0, pages: [] });
  });

  test.describe('right in front of an inscription', () => {
    const PREVIEW = `/preview/${INSCRIPTION.txid}i0`;
    const pages = (page: Page) => page.evaluate(() => (window as unknown as Win).__bitmap3d?.faces.pages);
    /** Straight at the inscription's side, filling much of the view, or from 'behind' it. */
    const front = (page: Page, side: 'front' | 'behind' = 'front', k = 1.2) => page.evaluate(
      ([i, z, far]) => (window as unknown as Win).__bitmap3d?.viewCube(i as string, [0, 0.05, z as number], far as number, 40), [INSCRIPTION.txid, side === 'front' ? 1 : -1, k] as const);

    const GREEN = [0, 0xf0, 0];
    /** The colour in the middle of the view, as the browser shows it. */
    const middle = async (page: Page) => {
      const png = (await page.getByTestId('bitmap3d-host').screenshot()).toString('base64');
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d') as CanvasRenderingContext2D;
        g.drawImage(img, 0, 0);
        return [...g.getImageData(img.width / 2, img.height / 2, 1, 1).data].slice(0, 3);
      }, png);
    };

    test.beforeEach(async ({ page }) => {
      await page.route('**/preview/**', (route) => route.fulfill({
        contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#00f000"></body>',
      }));
      // The first cube of the row, so nothing stands between it and the camera.
      const txs = [INSCRIPTION];
      await mount(page, 980_455, [6], txs);
    });

    test('its live page stands on the cube, sandboxed, and shows through the canvas', async ({ page }) => {
      expect(await front(page)).toBe(true);
      await expect.poll(() => pages(page), { timeout: 15_000 }).toEqual([{ id: INSCRIPTION.txid, loaded: true }]);

      const frame = page.locator('.cube-pages iframe');
      await expect(frame).toHaveAttribute('src', PREVIEW);
      await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
      // What a reader sees in the middle of the view is the page's own green.
      await expect.poll(() => middle(page)).toEqual(GREEN);
      // And the page lies under the canvas: what the canvas draws there covers it.
      await page.addStyleTag({ content: '[data-testid="bitmap3d-host"] > canvas { background: #00f; }' });
      expect(await middle(page)).toEqual([0, 0, 255]);
    });

    test('from behind, or from afar, no page is loaded, and stepping away closes it', async ({ page }) => {
      const asked: string[] = [];
      page.on('request', (r) => { if (r.url().includes('/preview/')) asked.push(r.url()); });

      expect(await front(page, 'behind')).toBe(true);
      await shows(page, INSCRIPTION.txid).toMatchObject({ detailed: true });
      expect(await front(page, 'front', 8)).toBe(true);
      await page.waitForFunction((n) => (window as unknown as { __bitmap3d: { directFrames: number } }).__bitmap3d.directFrames > n,
        await page.evaluate(() => (window as unknown as { __bitmap3d: { directFrames: number } }).__bitmap3d.directFrames));
      expect(await pages(page)).toEqual([]);
      expect(asked).toEqual([]);

      await front(page);
      await expect.poll(() => pages(page), { timeout: 15_000 }).toEqual([{ id: INSCRIPTION.txid, loaded: true }]);
      await front(page, 'front', 8);
      await expect.poll(() => pages(page)).toEqual([]);
      await expect(page.locator('.cube-pages iframe')).toHaveCount(0);
    });
  });
});
