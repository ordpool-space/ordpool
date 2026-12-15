import { test, expect } from '@playwright/test';
import { regtestServiceUrls } from 'ordpool-sdk/e2e';

/**
 * The start page is the next block. `/` has its own route with its own
 * MasterPageComponent (app-routing.module.ts, bitcoin-graphs.module.ts), so
 * every navigation to it, also a click on the logo from any other page,
 * creates that component anew, and its constructor redirects `/` to
 * `/mempool-block/0` (master-page.component.ts). No wallet involved.
 */
const FRONTEND_URL = regtestServiceUrls().app;

test('a click on the logo from another page lands on the next block', async ({ page }) => {
  await page.goto(`${FRONTEND_URL}/inscribe`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/inscribe$/);
  // Two brand links exist (wide and narrow layout); the visible one is clicked.
  await page.locator('a.navbar-brand:visible').click();
  await expect(page).toHaveURL(/\/mempool-block\/0$/);
});

test('opening / lands on the next block', async ({ page }) => {
  await page.goto(`${FRONTEND_URL}/`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/mempool-block\/0$/);
});
