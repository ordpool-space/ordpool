import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/**
 * The privacy policy says what ordpool.space does, and nothing in another
 * operator's name: no nginx log, no matomo, no accelerator, no upstream host.
 * The footer's Legal column links to it.
 */

const SECTIONS = [
  'ordpool.space has no accounts, sets no tracking cookies and never sees your keys.',
  'Cloudflare delivers the site and its API and processes your IP address to do so. We count visits with Cloudflare Web Analytics, which uses no cookies.',
  'Our server keeps technical logs for as long as we need them to run the site. They contain errors and the requested address, which may include a Bitcoin address or txid you looked up.',
  'Transactions you send through ordpool.space are recorded with their txid, time and the sending site. They are public on the blockchain anyway.',
  'Your browser stores your language choice, your form inputs and the history of your own transactions.',
];

test('the privacy policy describes ordpool.space and only ordpool.space', async ({ page }) => {
  await visit(page, '/privacy-policy', { wallet: false });
  const policy = page.getByTestId('privacy-policy');
  await expect(policy.getByRole('heading', { level: 2 })).toHaveText('Privacy Policy');
  const text = (await policy.innerText()).replace(/\s+/g, ' ');
  for (const section of SECTIONS) {
    expect(text, section).toContain(section);
  }
  // Everything the route renders, not only the policy block.
  const page_ = (await page.locator('app-privacy-policy').innerText()).replace(/\s+/g, ' ');
  for (const foreign of [/mempool/i, /nginx/i, /matomo/i, /accelerator/i, /square/i]) {
    expect(page_, String(foreign)).not.toMatch(foreign);
  }
});

test('the footer links the privacy policy', async ({ page }) => {
  await visit(page, '/about', { wallet: false });
  const link = page.getByTestId('footer-privacy-policy');
  await expect(link).toHaveText('Privacy Policy');
  await link.click();
  await expect(page).toHaveURL(/\/privacy-policy$/);
  await expect(page.getByTestId('privacy-policy').getByRole('heading', { level: 2 })).toHaveText('Privacy Policy');
});
