import { expect, Page, test } from '@playwright/test';
import { BITCOIN_ORANGE, brandToggleProblem, contrast, settledPair } from '../shared/contrast';
import { ADDRESS, CONFIRMED, EMPTY_ADDRESS, HISTORY, MEMPOOL, PAGE_SIZE, UNCONFIRMED, ids, setUpPaging, shownTxids } from './paging-harness';

/**
 * Numbered paging of the address history (ORDPOOL_ADDRESS_PAGING) on the real
 * page against a stubbed server (paging-harness.ts), at a phone, a tablet and
 * a desktop width. Every view lives in the query string (`page`, `order`), so
 * the checks also read the URL: a view must be shareable and Back must
 * restore it. 60 confirmed rows at 25 per page are three pages, the last one
 * short.
 */

const VIEWPORTS = [
  { name: 'mobile', viewport: { width: 390, height: 844 } },
  { name: 'tablet', viewport: { width: 768, height: 1024 } },
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
];

const pages = (page: Page, part: 'top' | 'bottom' = 'top') => page.getByTestId(`pager-pages-${part}`);
const pageLink = (page: Page, label: string, part: 'top' | 'bottom' = 'top') =>
  pages(page, part).locator('a.page-link').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
const active = (page: Page, part: 'top' | 'bottom' = 'top') => pages(page, part).locator('li.page-item.active');
const query = (page: Page) => new URL(page.url()).search;

async function expectRows(page: Page, txids: string[]) {
  await expect.poll(() => shownTxids(page)).toEqual(txids);
}

async function expectActivePage(page: Page, n: number) {
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toContainText(String(n));
}

const DESC = ids(HISTORY);
const ASC = DESC.slice().reverse();
const NEWEST_UNCONFIRMED = ids(MEMPOOL).reverse(); // later first-seen first
const FIRST = [...NEWEST_UNCONFIRMED, ...DESC.slice(0, PAGE_SIZE)];

for (const { name, viewport } of VIEWPORTS) {
  test.describe(`address paging at ${name} ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('first page newest first, a page number, the last page, browser Back', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, FIRST);
      await expect(page.getByTestId('address-tx-total')).toHaveText(`${CONFIRMED + UNCONFIRMED} transactions`);
      expect(h.chainRequests).toEqual([`/txs/chain?order=desc&limit=${PAGE_SIZE}`]);
      await expectActivePage(page, 1);
      await expect(pages(page).locator('a.page-link')).toHaveText(['««', '«', /^\s*1/, '2', '3', '»', '»»']);

      await pageLink(page, '2').click();
      await expect.poll(() => query(page)).toBe('?page=2');
      await expectRows(page, DESC.slice(25, 50));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain?order=desc&limit=${PAGE_SIZE}&offset=25`);
      await expectActivePage(page, 2);

      await pages(page).getByRole('link', { name: 'Last' }).click();
      await expect.poll(() => query(page)).toBe('?page=3');
      await expectRows(page, DESC.slice(50));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain?order=desc&limit=${PAGE_SIZE}&offset=50`);
      await expect(pages(page).locator('li.page-item', { has: page.getByRole('link', { name: 'Next' }) })).toHaveClass(/disabled/);

      await page.goBack();
      await expect.poll(() => query(page)).toBe('?page=2');
      await expectRows(page, DESC.slice(25, 50));
      await page.goBack();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, FIRST);
      expect(h.unanswered).toEqual([]);
    });

    test('the balance chart stays while the pages change: its history is asked once per address', async ({ page }) => {
      const h = await setUpPaging(page);
      const summary = (address: string) => `/api/address/${address}/txs/summary?limit=5000`;
      const summaries = () => h.addressRequests.filter((r) => r.includes('/txs/summary'));
      const chart = page.locator('app-address-graph');
      // Drawn: the chart has its lines and no spinner lies over it.
      const drawn = async () => {
        await expect.poll(() => chart.locator('svg path').count()).toBeGreaterThan(0);
        await expect(chart.locator('.spinner-border')).toHaveCount(0);
      };
      // The chosen period is the one that cannot be clicked: class "inactive".
      const chosenPeriod = page.locator('.widget-toggler a.inactive');
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, FIRST);
      // The chart waits for the exchange rate, which comes over the websocket.
      h.send({ conversions: { time: HISTORY[0].status.block_time, USD: 50_000 } });
      await drawn();
      expect(summaries()).toEqual([summary(ADDRESS)]);
      // A mark on the element: a chart built anew would not carry it.
      await chart.evaluate((el) => el.setAttribute('data-kept', 'yes'));
      const kept = async () => {
        await expect(page.locator('app-address-graph[data-kept="yes"]')).toHaveCount(1);
        await drawn();
      };

      // The first page begins with an unconfirmed transaction, so the chart opens on "recent"; the reader's choice holds.
      await expect(chosenPeriod).toHaveText('recent');
      await page.locator('.widget-toggler').getByRole('link', { name: 'all' }).click();
      await expect(chosenPeriod).toHaveText('all');

      // Next asks for one page, nothing else about the address.
      h.addressRequests.length = 0;
      await pages(page).getByRole('link', { name: 'Next' }).click();
      await expectRows(page, DESC.slice(25, 50));
      await drawn();
      expect(h.addressRequests).toEqual([`/api/address/${ADDRESS}/txs/chain?order=desc&limit=${PAGE_SIZE}&offset=25`]);
      await kept();
      await expect(chosenPeriod).toHaveText('all');
      await pages(page).getByRole('link', { name: 'Last' }).click();
      await expectRows(page, DESC.slice(50));
      await page.getByTestId('pager-order-asc').click();
      await expectRows(page, ASC.slice(0, PAGE_SIZE));
      await kept();
      await expect(chosenPeriod).toHaveText('all');
      expect(h.addressRequests).toEqual([
        `/api/address/${ADDRESS}/txs/chain?order=desc&limit=${PAGE_SIZE}&offset=25`,
        `/api/address/${ADDRESS}/txs/chain?order=desc&limit=${PAGE_SIZE}&offset=50`,
        `/api/address/${ADDRESS}/txs/chain?order=asc&limit=${PAGE_SIZE}`,
      ]);

      // A live transaction and its block move the totals; the chart shows what it loaded with.
      h.addressRequests.length = 0;
      const live = { ...MEMPOOL[0], txid: 'feed'.padEnd(64, '0') };
      h.send({ 'address-transactions': [live] });
      await expect(page.getByTestId('address-tx-total')).toHaveText(`${CONFIRMED + UNCONFIRMED + 1} transactions`);
      h.send({ 'block-transactions': [{ ...live, status: HISTORY[0].status }] });
      await expect(page.getByTestId('pager-unconfirmed-line')).toContainText(`${UNCONFIRMED} unconfirmed`);
      await kept();
      expect(h.addressRequests).toEqual([]);

      // Another address has another history.
      const other = HISTORY[0].vin[0].prevout.scriptpubkey_address;
      await page.locator(`app-transactions-list a[href="/address/${other}"]`).first().click();
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/address/${other}`);
      await drawn();
      await expect(page.locator('app-address-graph[data-kept]')).toHaveCount(0);
      expect(summaries()).toEqual([summary(other)]);
      expect(h.unanswered).toEqual([]);
    });

    test('blocks named again: totals, balance and order stay as the server has them', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, FIRST);
      const total = page.getByTestId('address-tx-total');
      await expect(total).toHaveText(`${CONFIRMED + UNCONFIRMED} transactions`);
      const figures = () => page.locator('table', { hasText: 'Confirmed balance' }).innerText();
      const before = await figures();

      for (const [order, rows] of [['desc', FIRST], ['asc', ASC.slice(0, PAGE_SIZE)]] as const) {
        if (order === 'asc') {
          await page.getByTestId('pager-order-asc').click();
          await expectRows(page, [...rows]);
        }
        h.addressRequests.length = 0;
        // The whole confirmed history, block by block, as a restarted backend names its latest blocks.
        for (let i = CONFIRMED - 2; i >= 0; i -= 2) { h.send({ 'block-transactions': HISTORY.slice(i, i + 2) }); }
        // The page has taken them all once it asks for the totals; one question for all.
        await expect.poll(() => h.addressRequests).toEqual([`/api/address/${ADDRESS}`]);
        await expect(total).toHaveText(`${CONFIRMED + UNCONFIRMED} transactions`);
        expect(await figures()).toBe(before);
        await expectRows(page, [...rows]);
        await expect(page.getByTestId('pager-new-transactions')).toHaveCount(0);
      }
      expect(h.unanswered).toEqual([]);
    });

    test('the numbers below the list move the view as well', async ({ page }) => {
      await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, FIRST);
      await pageLink(page, '3', 'bottom').click();
      await expect.poll(() => query(page)).toBe('?page=3');
      await expectRows(page, DESC.slice(50));
      await expect(active(page, 'bottom')).toContainText('3');
      await pages(page, 'bottom').getByRole('link', { name: 'First' }).click();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, FIRST);
    });

    test('oldest first: page 1 of the other order, its pages, the way back to the newest', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}?page=2`);
      await expectRows(page, DESC.slice(25, 50));

      await page.getByTestId('pager-order-asc').click();
      await expect.poll(() => query(page)).toBe('?order=asc');
      await expectRows(page, ASC.slice(0, PAGE_SIZE));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain?order=asc&limit=${PAGE_SIZE}`);
      await expect(page.getByTestId('pager-order-asc')).toHaveAttribute('aria-current', 'true');
      await expect(page.getByTestId('pager-unconfirmed-line')).toHaveText(/2 unconfirmed transactions are listed under\s+newest first\./);

      await pageLink(page, '3').click();
      await expect.poll(() => query(page)).toBe('?order=asc&page=3');
      await expectRows(page, ASC.slice(50));

      await page.reload();
      await expectRows(page, ASC.slice(50));
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain?order=asc&limit=${PAGE_SIZE}&offset=50`);

      await page.getByTestId('pager-unconfirmed-line').getByRole('link', { name: 'newest first' }).click();
      await expect.poll(() => query(page)).toBe('');
      await expectRows(page, FIRST);
    });

    test('the chosen order and the current page are filled Bitcoin orange and plainly apart from the others', async ({ page }) => {
      await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}`);
      await expectRows(page, FIRST);
      const on = await settledPair(page.getByTestId('pager-order-desc'));
      const off = await settledPair(page.getByTestId('pager-order-asc'));
      expect(brandToggleProblem(on, off), 'order toggle').toBeNull();

      const current = await settledPair(active(page).locator('.page-link'));
      const other = await settledPair(pageLink(page, '2'));
      expect(current.bg.join(), `current page ${JSON.stringify(current)}`).toBe(BITCOIN_ORANGE.join());
      expect(current.fg.every((v) => v >= 250), `current page label is white ${JSON.stringify(current)}`).toBe(true);
      expect(contrast(current.bg, other.bg), `current page apart from page 2 ${JSON.stringify(other)}`).toBeGreaterThanOrEqual(3);
    });

    test('a shared link opens its page; a malformed value falls back to page 1; a page past the end lands on the last', async ({ page }) => {
      const h = await setUpPaging(page);
      await page.goto(`/address/${ADDRESS}?order=asc&page=2`);
      await expectRows(page, ASC.slice(25, 50));
      expect(h.chainRequests).toEqual([`/txs/chain?order=asc&limit=${PAGE_SIZE}&offset=25`]);

      await page.goto(`/address/${ADDRESS}?order=sideways&page=0`);
      await expectRows(page, FIRST);
      expect(h.chainRequests.at(-1)).toBe(`/txs/chain?order=desc&limit=${PAGE_SIZE}`);

      await page.goto(`/address/${ADDRESS}?page=9`);
      await expect.poll(() => query(page)).toBe('?page=3');
      await expectRows(page, DESC.slice(50));
      await expectActivePage(page, 3);
    });

    test('loading says so until the page arrives', async ({ page }) => {
      const h = await setUpPaging(page, { hold: true });
      await page.goto(`/address/${ADDRESS}`);
      await expect.poll(() => h.chainRequests.length).toBe(1);
      await expect(page.locator('.skeleton-loader').first()).toBeVisible();
      expect(await shownTxids(page)).toEqual([]);
      h.release();
      await expectRows(page, FIRST);
      await expect(page.locator('.skeleton-loader')).toHaveCount(0);
    });

    test('a 503: one neutral error, and "Try again" loads the page', async ({ page }) => {
      await setUpPaging(page, { chain: 'unavailable', once: true });
      await page.goto(`/address/${ADDRESS}?page=2`);
      const error = page.getByTestId('pager-error');
      await expect(error).toHaveAttribute('role', 'alert');
      await expect(error).toContainText('Could not load this page of the history.');
      expect(await shownTxids(page)).toEqual([]);
      await error.getByTestId('pager-retry').click();
      await expectRows(page, DESC.slice(25, 50));
      await expect(error).toHaveCount(0);
    });

    test('an answer in the wrong order is an error, never shown as history', async ({ page }) => {
      await setUpPaging(page, { chain: 'wrong-order' });
      await page.goto(`/address/${ADDRESS}`);
      await expect(page.getByTestId('pager-error')).toContainText('the page is not in descending block order');
      expect(await shownTxids(page)).toEqual([]);
    });

    test('501: the full history without paging and without an error', async ({ page }) => {
      const h = await setUpPaging(page, { chain: 'unpaged' });
      await page.goto(`/address/${ADDRESS}?order=asc`);
      await expectRows(page, FIRST);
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
      await expect(pages(page)).toHaveCount(0);
      await expect(pages(page, 'bottom')).toHaveCount(0);
    });

    test('flag off: the upstream history, the paging query ignored', async ({ page }) => {
      const h = await setUpPaging(page, { paging: false });
      await page.goto(`/address/${ADDRESS}?order=asc&page=2`);
      await expectRows(page, FIRST);
      expect(h.chainRequests).toEqual([]);
      await expect(page.getByTestId('pager-settings')).toHaveCount(0);
    });
  });
}
