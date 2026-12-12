import { expect, Page, test } from '@playwright/test';
import { contrast, renderedPair } from '../shared/contrast';
import { ADDRESS, CONFIRMED, EMPTY_ADDRESS, HISTORY, MEMPOOL, UNCONFIRMED, ids, setUpPaging, shownTxids } from './paging-harness';

/**
 * Keyset paging of the address history (ORDPOOL_ADDRESS_PAGING) on the real
 * page against a stubbed server (paging-harness.ts), at a phone, a tablet and
 * a desktop width. Each control is a link to its query string, so the checks
 * also read the URL: a view must be shareable and Back must restore it.
 */

const VIEWPORTS = [
  { name: 'mobile', viewport: { width: 390, height: 844 } },
  { name: 'tablet', viewport: { width: 768, height: 1024 } },
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
];

const top = (page: Page) => page.getByTestId('pager-nav-top');
const step = (page: Page, which: 'start' | 'backward' | 'forward' | 'end') => top(page).getByTestId(`pager-${which}`);
const query = (page: Page) => new URL(page.url()).search;

async function expectRows(page: Page, txids: string[]) {
  await expect.poll(() => shownTxids(page)).toEqual(txids);
}

async function expectEnabled(page: Page, which: 'start' | 'backward' | 'forward' | 'end', enabled: boolean) {
  const el = step(page, which);
  if (enabled) {
    await expect(el).not.toHaveAttribute('aria-disabled', 'true');
    await expect(el).toHaveAttribute('href', /.+/);
  } else {
    await expect(el).toHaveAttribute('aria-disabled', 'true');
  }
}

const DESC = ids(HISTORY);
const ASC = DESC.slice().reverse();
const NEWEST_UNCONFIRMED = ids(MEMPOOL).reverse(); // later first-seen first

for (const { name, viewport } of VIEWPORTS) {
  test.describe(`address paging at ${name} ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('first page newest first, Older, Newer back, browser Back', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      await expect(page.getByTestId('address-tx-total')).toHaveText(`${CONFIRMED + UNCONFIRMED} transactions`);
      expect(h.chainRequests).toEqual(['/txs/chain?order=desc&limit=26']);
      await expectEnabled(page, 'start', false);
      await expectEnabled(page, 'backward', false);
      await expectEnabled(page, 'forward', true);
      await expectEnabled(page, 'end', true);
      await expect(step(page, 'backward')).toHaveText('‹ Newer');
      await expect(step(page, 'forward')).toHaveText('Older ›');

      await step(page, 'forward').click();
      await expect.poll(() => query(page)).toBe(`?after=${DESC[24]}`);
      await expectRows(page, DESC.slice(25, 50));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain/${DESC[24]}?order=desc&limit=26`);
      await expectEnabled(page, 'backward', true);

      await step(page, 'backward').click();
      await expect.poll(() => query(page)).toBe(`?before=${DESC[25]}`);
      await expectRows(page, DESC.slice(0, 25));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain/${DESC[25]}?order=asc&limit=26`);
      // this page reaches the newest confirmed row: no step to an empty page
      await expectEnabled(page, 'backward', false);
      await expectEnabled(page, 'forward', true);

      await page.goBack();
      await expect.poll(() => query(page)).toBe(`?after=${DESC[24]}`);
      await expectRows(page, DESC.slice(25, 50));
      await page.goBack();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      expect(h.unanswered).toEqual([]);
    });

    test('Oldest and Newest jumps; the last page ends the way', async ({ page }) => {
      await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);

      // the far end is the first page of the other order, no extra query key
      await step(page, 'end').click();
      await expect.poll(() => query(page)).toBe('?order=asc');
      await expectRows(page, ASC.slice(0, 25));
      await expectEnabled(page, 'start', false);
      await expectEnabled(page, 'backward', false);
      await expectEnabled(page, 'forward', true);
      await expectEnabled(page, 'end', true);
      await expect(step(page, 'end')).toHaveText('Newest');

      await step(page, 'end').click();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);

      // 60 rows at 25: the third page is short and ends the way
      await step(page, 'forward').click();
      await expectRows(page, DESC.slice(25, 50));
      await expectEnabled(page, 'forward', true);
      await step(page, 'forward').click();
      await expectRows(page, DESC.slice(50));
      await expectEnabled(page, 'forward', false);
      await expectEnabled(page, 'end', false);
    });

    test('page size and direction; the URL restores the view on reload', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);

      await page.getByTestId('pager-size-50').first().click();
      await expect.poll(() => query(page)).toBe('?limit=50');
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 50)]);
      await expect(page.getByTestId('pager-size-50').first()).toHaveAttribute('aria-current', 'true');

      await page.getByTestId('pager-order-asc').first().click();
      await expect.poll(() => query(page)).toBe('?order=asc&limit=50');
      await expectRows(page, ASC.slice(0, 50));
      await expect(page.getByTestId('pager-unconfirmed-line')).toHaveText(/2 unconfirmed transactions are listed under\s+newest first\./);
      await expect(step(page, 'forward')).toHaveText('Newer ›');
      await expect(step(page, 'start')).toHaveText('Oldest');

      await step(page, 'forward').click();
      await expect.poll(() => query(page)).toBe(`?order=asc&limit=50&after=${ASC[49]}`);
      await expectRows(page, ASC.slice(50));

      await page.reload();
      await expectRows(page, ASC.slice(50));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain/${ASC[49]}?order=asc&limit=51`);

      await page.getByTestId('pager-unconfirmed-line').getByRole('link', { name: 'newest first' }).click();
      await expect.poll(() => query(page)).toBe('?limit=50');
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 50)]);
    });

    test('the toggles: every label readable, the chosen one plainly different from the others', async ({ page }) => {
      await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      for (const [chosen, other] of [['pager-order-desc', 'pager-order-asc'], ['pager-size-25', 'pager-size-50']]) {
        const on = await renderedPair(page.getByTestId(chosen).first());
        const off = await renderedPair(page.getByTestId(other).first());
        const report = `${chosen} ${JSON.stringify(on)} vs ${other} ${JSON.stringify(off)}`;
        // AA normal text for each label, and 3:1 between the two states' grounds (WCAG non-text contrast)
        expect(contrast(on.fg, on.bg), report).toBeGreaterThanOrEqual(4.5);
        expect(contrast(off.fg, off.bg), report).toBeGreaterThanOrEqual(4.5);
        expect(contrast(on.bg, off.bg), report).toBeGreaterThanOrEqual(3);
      }
    });

    test('a shared link opens its page; malformed values fall back to the first page', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}?order=asc&limit=100&before=${ASC[59]}`);
      await expectRows(page, ASC.slice(0, 59));
      expect(h.chainRequests).toEqual([`/txs/chain/${ASC[59]}?order=desc&limit=101`]);

      await page.goto(`/address/${ADDRESS}?order=sideways&limit=7&after=not-a-txid`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      expect(h.chainRequests.at(-1)).toBe('/txs/chain?order=desc&limit=26');
    });

    test('loading says so until the page arrives', async ({ page }) => {
      const h = await setUpPaging(page, { hold: true });
      await page.goto(`/address/${ADDRESS}`);
      await expect.poll(() => h.chainRequests.length).toBe(1);
      await expect(page.locator('.skeleton-loader').first()).toBeVisible();
      expect(await shownTxids(page)).toEqual([]);
      h.release();
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      await expect(page.locator('.skeleton-loader')).toHaveCount(0);
    });

    test('still indexing: a calm notice with the retry time, and "Try again" loads the page', async ({ page }) => {
      await setUpPaging(page, { chain: 'building', once: true });
      await page.goto(`/address/${ADDRESS}`);
      const notice = page.getByTestId('pager-notice-building');
      await expect(notice).toContainText('History for this address is still being indexed.');
      await expect(notice).toContainText('Try again in about 30 seconds.');
      await expect(page.locator('[role=alert]')).toHaveCount(0);
      await expect(notice.locator('xpath=ancestor::*[@aria-live="polite"]')).toHaveCount(1);
      await notice.getByTestId('pager-retry').click();
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      await expect(notice).toHaveCount(0);
    });

    test('page read budget: the notice offers a smaller page and the other direction', async ({ page }) => {
      await setUpPaging(page, { chain: 'budget', once: true });
      await page.goto(`/address/${ADDRESS}?limit=100`);
      const notice = page.getByTestId('pager-notice-budget');
      await expect(notice).toContainText('Choose a smaller page size or the other direction.');
      await expect(page.locator('[role=alert]')).toHaveCount(0);
      await notice.getByTestId('pager-size-25').click();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
    });

    test('view too far ahead: a notice and "Try again"', async ({ page }) => {
      await setUpPaging(page, { chain: 'ahead', once: true });
      await page.goto(`/address/${ADDRESS}`);
      const notice = page.getByTestId('pager-notice-ahead');
      await expect(notice).toContainText('Try again in about 2 seconds.');
      await notice.getByTestId('pager-retry').click();
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
    });

    test('server busy: an error with "Try again"', async ({ page }) => {
      await setUpPaging(page, { chain: 'busy', once: true });
      await page.goto(`/address/${ADDRESS}`);
      const error = page.getByTestId('pager-error-busy');
      await expect(error).toHaveAttribute('role', 'alert');
      await expect(error).toContainText('Our server is busy. Try again in about 5 seconds.');
      await error.getByTestId('pager-retry').click();
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
    });

    test('an answer in the wrong order is an error, never shown as history', async ({ page }) => {
      await setUpPaging(page, { chain: 'wrong-order' });
      await page.goto(`/address/${ADDRESS}`);
      await expect(page.getByTestId('pager-error-mismatch')).toContainText('do not match this page');
      expect(await shownTxids(page)).toEqual([]);
    });

    test('501: the full history without paging and without an error', async ({ page }) => {
      const h = await setUpPaging(page, { chain: 'unpaged' });
      await page.goto(`/address/${ADDRESS}?order=asc`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      expect(h.chainRequests).toHaveLength(1);
      await expect(page.getByTestId('pager-settings')).toHaveCount(0);
      await expect(page.locator('[role=alert]')).toHaveCount(0);
      await expect(page.locator('app-address h2.text-start').last()).toContainText(`27 of ${CONFIRMED + UNCONFIRMED} transactions`);
    });

    test('an address without transactions', async ({ page }) => {
      await setUpPaging(page);
      await page.goto(`/address/${EMPTY_ADDRESS}`);
      await expect(page.getByTestId('pager-empty')).toHaveText('No transactions to show.');
      await expect(page.getByTestId('address-tx-total')).toHaveText('0 transactions');
      for (const which of ['start', 'backward', 'forward', 'end'] as const) {
        await expectEnabled(page, which, false);
      }
    });

    test('flag off: the upstream history, the paging query ignored', async ({ page }) => {
      const h = await setUpPaging(page, { paging: false });
      await page.goto(`/address/${ADDRESS}?order=asc&limit=50`);
      await expectRows(page, [...NEWEST_UNCONFIRMED, ...DESC.slice(0, 25)]);
      expect(h.chainRequests).toEqual([]);
      await expect(page.getByTestId('pager-settings')).toHaveCount(0);
    });
  });
}
