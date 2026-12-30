import { test, expect, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { visit } from './form-harness';

/**
 * The block page's table fits a phone: nothing in Ordpool's own rows makes it
 * wider than the page, so no row, mempool's own included, is cut at the right.
 *
 * The block is the answer of api.ordpool.space for block 981332, captured on
 * 2026-12-23, with the longest values the protocols allow put in: a rune name
 * of 28 letters with a spacer between each two, and fee sums in the millions.
 */

const BLOCK = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'block-981332.json'), 'utf8'));
/** u128::MAX in the rune alphabet, the longest name there is, with every spacer set. */
const LONGEST_RUNE = 'BCGDENLQRQWDSLRUGSNLBTMFIJAV'.split('').join('•');
const SECTIONS = ['cat21', 'inscriptions', 'runes', 'brc20', 'src20'];

async function openBlock(page: Page, runes: object = {}, fees: object = {}): Promise<void> {
  const stats = BLOCK.extras.ordpoolStats;
  const block = { ...BLOCK, extras: { ...BLOCK.extras, ordpoolStats: { ...stats,
    fees: { ...stats.fees, cat21Mints: 123_456_789, inscriptionMints: 123_456_789, runeMints: 123_456_789, nonUncommonRuneMints: 123_456_789, brc20Mints: 123_456_789, src20Mints: 123_456_789, ...fees },
    runes: { ...stats.runes, mostActiveMint: '840000:3', mostActiveNonUncommonMint: '840000:3', runeMintActivity: [['840000:3', 12_345]],
      runeEtchAttempts: [{ txId: 'ab'.repeat(32), runeId: '840000:3', runeName: LONGEST_RUNE, symbol: '⧉' }], ...runes } } } };
  await visit(page, '/about', { wallet: false });
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/(v1\/)?block\//, (r) => r.fulfill(json(/\/block\/[0-9a-f]{64}$/.test(r.request().url()) ? block : [])));
  await page.route(/^https:\/\/ord\.ordpool\.space\/rune\//, (r) => r.fulfill(json({ entry: { etching: 'ab'.repeat(32), spaced_rune: LONGEST_RUNE, symbol: '⧉' }, id: '840000:3', mintable: false, parent: null })));
  await page.goto(`/block/${BLOCK.id}`);
  for (const section of SECTIONS) {
    const toggle = page.getByTestId(`ordpool-section-toggle-${section}`);
    if (await toggle.getAttribute('aria-expanded') !== 'true') { await toggle.click(); }
  }
  await expect(page.getByTestId('ordpool-mint-fees')).toHaveCount(6);
  await expect(page.locator('app-runestone-id-to-link', { hasText: LONGEST_RUNE }).first()).toBeVisible();
}

for (const width of [390, 360]) {
  test(`the block's table is no wider than a page of ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openBlock(page);
    const { table, room, wide } = await page.getByTestId('ordpool-section-toggle-runes').evaluate((el) => {
      const t = el.closest('table') as HTMLTableElement;
      const box = t.parentElement as HTMLElement;
      const right = box.getBoundingClientRect().right;
      return { table: t.scrollWidth, room: box.clientWidth,
        wide: Array.from(t.querySelectorAll('td, td *')).filter((e) => e.getBoundingClientRect().right > right + 0.5).map((e) => (e.textContent ?? '').trim().slice(0, 40)).slice(0, 5) };
    });
    expect(wide, 'nothing reaches past the right edge').toEqual([]);
    expect(table, 'the table fits its box').toBeLessThanOrEqual(room);
  });
}

test('UNCOMMON•GOODS breaks after its spacer, never inside a word', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await openBlock(page, { runeMintActivity: [['1:0', 4]] });
  const name = page.locator('.table-row app-runestone-id-to-link');
  await expect(name).toHaveText('⧉ UNCOMMON•GOODS');
  // The column narrows with the window: the name has to break at one of these widths.
  const breaks: boolean[] = [];
  for (const width of [390, 375, 360, 340, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const words = await name.evaluate((el) => ['UNCOMMON', 'GOODS'].map((word) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(word);
        if (at >= 0) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + word.length);
          return Array.from(range.getClientRects()).map((rect) => Math.round(rect.top));
        }
      }
      return [];
    }));
    expect(words.map((tops) => tops.length), `each word stands on one line at ${width} px`).toEqual([1, 1]);
    breaks.push(words[1][0] > words[0][0]);
  }
  expect(breaks, 'the name breaks at the narrowest width').toContain(true);
});

for (const [kind, sats, written] of [['the longest one in sats', 999_999, '999\u00a0999\u00a0sats'], ['one in bitcoin', 123_456_789, '1.23456789\u00a0BTC']] as const) {
  test(`a large amount never breaks inside the number, ${kind}, and the table still fits 360 px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 900 });
    await openBlock(page, {}, { cat21Mints: sats });
    await expect(page.getByTestId('ordpool-mint-fees').first()).toContainText(written);
    // The value cell may wrap between the amount and its fiat half, but the amount (its digit
    // groups and its unit joined by U+00A0) stays on one line: a space in it is never a line break.
    const amountLines = await page.getByTestId('ordpool-mint-fees').first().evaluate((el) => {
      const text = el.textContent ?? '';
      const fiatAt = text.indexOf(' ('); // the one plain space, before the fiat half
      const amount = (fiatAt >= 0 ? text.slice(0, fiatAt) : text).trim(); // inner spaces are U+00A0
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(amount);
        if (at >= 0) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + amount.length);
          return range.getClientRects().length;
        }
      }
      return 0;
    });
    expect(amountLines, `"${written}" stays on one line, never split inside the number`).toBe(1);
    // The unbreakable amount is the widest value, and the block's own "Subsidy + fees" row wraps
    // on a narrow phone, so the table still fits its box.
    const { table, room } = await page.getByTestId('ordpool-section-toggle-runes').evaluate((el) => {
      const t = el.closest('table') as HTMLTableElement;
      const box = t.parentElement as HTMLElement;
      return { table: t.scrollWidth, room: box.clientWidth };
    });
    expect(table, 'the table fits its box').toBeLessThanOrEqual(room);
  });
}
