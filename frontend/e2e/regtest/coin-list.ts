import { expect, Locator, Page } from '@playwright/test';

/**
 * Open the coin list the way a person does: "Change" under Details (or "See
 * your coins" when nothing covers). On an expert-required verdict the list is
 * already open, so this returns at once.
 */
export async function openCoinList(page: Page): Promise<void> {
  const list = page.getByTestId('coin-list');
  if (await list.isVisible()) { return; }
  const toggle = page.getByTestId('coin-list-toggle').first();
  if (!(await toggle.isVisible())) {
    // /cat21-mint calls its details `mint-cost-details`, /inscribe `inscribe-cost-details`
    await page.locator('[data-testid="mint-cost-details"], [data-testid="inscribe-cost-details"]').first().locator('summary').click();
  }
  await toggle.click();
  await expect(list).toBeVisible();
}

/** The coin card that names `outpoint` (`<txid>:<vout>`, the full value in its title). */
export function coinCard(page: Page, outpoint: string): Locator {
  return page.getByTestId('utxo-row').filter({ has: page.locator(`[data-testid="utxo-row-outpoint"][title="${outpoint}"]`) }).first();
}
