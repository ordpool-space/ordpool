import { test, expect } from '@playwright/test';
import * as path from 'node:path';
import { visit } from './form-harness';

/**
 * Real:   /inscribe on `ng serve -c ordpool-e2e` and the SDK's rare-sat scan
 * Faked:  the network answers (form-harness): one coin of common sats and one ord has not indexed, as it answers for a coin in the mempool
 * Proves: the page says that a coin could not be checked, and never that the wallet holds no rare sat
 */
const SHOTS = path.resolve(__dirname, '../../test-results/rare-sat-unknown');
const UNKNOWN = 'Couldn’t check 1 coin. It may still be waiting for a block, or ord did not answer. It isn’t ruled out; scan again later.';

for (const width of [1280, 390]) {
  test(`a coin waiting for a block is unchecked, not a coin without a rare sat (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/inscribe', { wallet: true, coins: 'unindexed' });
    await page.getByTestId('inscribe-advanced').locator('> summary').click();
    await page.getByTestId('inscribe-raresat-scan').click();
    await expect(page.getByTestId('inscribe-raresat-scan')).toHaveText('Scan again');
    await expect(page.getByTestId('inscribe-raresat-unknown')).toHaveText(UNKNOWN);
    await expect(page.getByTestId('inscribe-raresat-empty')).toHaveCount(0);
    await page.getByTestId('inscribe-raresat').screenshot({ path: path.join(SHOTS, `${width}.png`) });
  });
}

test('with every coin checked and none rare, the page says there is no rare sat', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await page.getByTestId('inscribe-advanced').locator('> summary').click();
  await page.getByTestId('inscribe-raresat-scan').click();
  await expect(page.getByTestId('inscribe-raresat-empty')).toHaveText('No rare sats on this wallet’s coins. Your inscription will land on a fresh sat.');
  await expect(page.getByTestId('inscribe-raresat-unknown')).toHaveCount(0);
});
