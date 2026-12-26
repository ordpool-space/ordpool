import { test, expect, Page, Worker } from '@playwright/test';
import { brotliCompressSync } from 'node:zlib';
import { visit } from './form-harness';

/**
 * Inscribed code on the transaction page, in a real browser with its real
 * worker: coloured where the highlighter finishes in time, plain otherwise.
 */

const TXID = '5e'.repeat(32);
const push = (b: Buffer): Buffer => b.length < 76 ? Buffer.concat([Buffer.from([b.length]), b])
  : Buffer.concat([Buffer.from([0x4d, b.length & 0xff, b.length >> 8]), b]);

/** A confirmed transaction whose first input reveals `text`, brotli-compressed, in one envelope. */
function inscribing(text: string, contentType: string): unknown {
  const script = Buffer.concat([
    Buffer.from([0x00, 0x63]), push(Buffer.from('ord')),
    Buffer.from([0x01, 0x01]), push(Buffer.from(contentType)),
    Buffer.from([0x01, 0x09]), push(Buffer.from('br')),
    Buffer.from([0x00]), push(brotliCompressSync(Buffer.from(text))), Buffer.from([0x68]),
  ]);
  const out = { scriptpubkey: '5120' + '11'.repeat(32), scriptpubkey_asm: 'OP_PUSHNUM_1 OP_PUSHBYTES_32 ' + '11'.repeat(32), scriptpubkey_type: 'v1_p2tr', scriptpubkey_address: 'bc1pzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsqwqu5r', value: 546 };
  return {
    txid: TXID, version: 2, locktime: 0, size: 400, weight: 700, sigops: 0, fee: 200,
    vin: [{ txid: 'aa'.repeat(32), vout: 0, prevout: { ...out, value: 746 }, scriptsig: '', scriptsig_asm: '', witness: ['22'.repeat(64), script.toString('hex'), 'c0' + '33'.repeat(32)], is_coinbase: false, sequence: 0xfffffffd }],
    vout: [out],
    status: { confirmed: true, block_height: 900000, block_hash: '00'.repeat(32), block_time: 1_750_000_000 },
  };
}

async function open(page: Page, text: string, contentType: string) {
  await page.route(`**/api/tx/${TXID}`, (r) => r.fulfill({ json: inscribing(text, contentType) }));
  await visit(page, `/tx/${TXID}`, { wallet: false });
  const viewer = page.locator('app-code-viewer');
  await expect(viewer).toBeVisible();
  return viewer;
}

test('an inscribed script is coloured', async ({ page }) => {
  const viewer = await open(page, 'function meow(){return "cat"}', 'text/javascript');
  await expect(viewer.locator('.hljs-keyword')).toHaveText(['function', 'return']);
  await expect(viewer.locator('.hljs-string')).toHaveText('"cat"');
});

test('text the highlighter does not finish in time is shown whole and plain', async ({ page }) => {
  const workers: Worker[] = [];
  let ended = 0;
  page.on('worker', (w) => { workers.push(w); w.on('close', () => { ended++; }); });
  const text = 'a'.repeat(999_999);
  const viewer = await open(page, text, 'text/javascript');
  await expect.poll(() => workers.length).toBe(1);
  // The page answers while the worker reads.
  expect(ended).toBe(0);
  await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(resolve); }), undefined);
  expect(ended).toBe(0);
  await expect.poll(() => ended, { timeout: 15_000 }).toBe(1);
  // The layout ends the code with a line break.
  expect(await viewer.locator('code').evaluate((e) => [e.textContent?.trimEnd().length, e.children.length])).toEqual([text.length, 0]);
});

test('without the worker file, as in a tab older than the last release, an inscribed script stays plain', async ({ page }) => {
  let refused = 0;
  await page.route(/highlight[^/]*worker/, (r) => { refused++; return r.fulfill({ status: 404, body: 'Not Found' }); });
  const report = page.waitForEvent('console', (m) => m.type() === 'error' && m.text().startsWith('Could not colour the code, showing it plain'));
  const viewer = await open(page, 'function meow(){return "cat"}', 'text/javascript');
  await report;
  expect(refused).toBe(1);
  expect(await viewer.locator('code').evaluate((e) => [e.textContent, e.children.length])).toEqual(['function meow(){return "cat"}', 0]);
});
