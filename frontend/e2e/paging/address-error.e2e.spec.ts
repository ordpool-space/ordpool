import { expect, Page, test } from '@playwright/test';
import { ADDRESS, setUpPaging, shownTxids } from './paging-harness';

/**
 * The address page when the address itself (`/api/address/<a>`) cannot be
 * loaded: one heading, one line naming the cause in words a visitor can act
 * on, and "Try again". No raw HTTP status text, and nothing addressed to
 * someone running their own backend.
 *
 * - 503 and 504: our server did not answer in time (the backend answers its
 *   upstream deadline and a full queue with 503 and Retry-After).
 * - No status (the connection failed, or the browser could not read the
 *   answer): the connection to our server failed.
 * - Any other status: the status in parentheses.
 */

const ADDRESS_ROUTE = /\/api\/address\/[^/?]+(\?.*)?$/;

type Failure = { status: number } | 'connection';

/**
 * The address lookup fails as given, every time (the app retries some
 * failures on its own), until `heal()`; then the harness answers it.
 */
async function failAddress(page: Page, failure: Failure): Promise<{ heal: () => void }> {
  let failing = true;
  await page.route(ADDRESS_ROUTE, (route) => {
    if (!failing) { return route.fallback(); }
    if (failure === 'connection') { return route.abort('failed'); }
    return route.fulfill({
      status: failure.status,
      contentType: 'text/plain',
      body: failure.status === 503 || failure.status === 504 ? 'upstream timeout' : 'internal error',
      headers: { 'access-control-allow-origin': '*', ...(failure.status === 503 ? { 'retry-after': '5' } : {}) },
    });
  });
  return { heal: () => { failing = false; } };
}

const CASES: { name: string; failure: Failure; cause: string }[] = [
  { name: '503', failure: { status: 503 }, cause: 'Our server did not answer in time. Addresses with a very long history can take longer than our limit.' },
  { name: '504', failure: { status: 504 }, cause: 'Our server did not answer in time. Addresses with a very long history can take longer than our limit.' },
  { name: 'no status', failure: 'connection', cause: 'The connection to our server failed.' },
  { name: '500', failure: { status: 500 }, cause: '(HTTP 500)' },
];

for (const { name, failure, cause } of CASES) {
  test(`address lookup fails (${name}): heading, cause, Try again loads the page`, async ({ page }) => {
    await setUpPaging(page, { paging: false });
    const lookup = await failAddress(page, failure);
    await page.goto(`/address/${ADDRESS}`);

    const error = page.getByTestId('address-error');
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(error.getByTestId('address-error-heading')).toHaveText('Could not load this address.');
    await expect(error.getByTestId('address-error-cause')).toHaveText(cause);
    const text = (await error.innerText()).replace(/\s+/g, ' ');
    for (const gone of [/Error loading address data/, /Gateway Timeout|Service Unavailable|Unknown error|Internal Server Error/, /your backend/, /stronger backend/]) {
      expect(text, String(gone)).not.toMatch(gone);
    }
    await expect(error.locator('a[href*="/docs/faq"]')).toHaveCount(0);

    lookup.heal();
    await error.getByTestId('address-error-retry').click();
    await expect.poll(() => shownTxids(page)).not.toEqual([]);
    await expect(page.getByTestId('address-error')).toHaveCount(0);
  });
}
