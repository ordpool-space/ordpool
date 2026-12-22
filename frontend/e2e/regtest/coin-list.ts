import { expect, Locator, Page } from '@playwright/test';

/**
 * Open the coin list the way a person does: "Change" under Details (or "See
 * your coins" when nothing covers). On an expert-required verdict the list is
 * already open, so this returns at once.
 *
 * Which of the three the page shows is only known once the coin scan has
 * answered: while "Checking your coins…" is up, none of them is the final
 * one. So this first waits for the scan to finish and for one entry point to
 * appear, then reads which one it is.
 */
export async function openCoinList(page: Page): Promise<void> {
  const list = page.getByTestId('coin-list');
  const toggle = page.getByTestId('coin-list-toggle').first();
  // /cat21-mint calls its details `mint-cost-details`, /inscribe `inscribe-cost-details`
  const details = page.locator('[data-testid="mint-cost-details"], [data-testid="inscribe-cost-details"]').first();
  await expect(page.getByTestId('funding-scanning-reason')).toHaveCount(0);
  await expect(list.or(toggle).or(details).first()).toBeVisible();
  if (await list.isVisible()) { return; }
  if (!(await toggle.isVisible())) {
    await details.locator('summary').click();
  }
  await toggle.click();
  await expect(list).toBeVisible();
}

/** The coin card that names `outpoint` (`<txid>:<vout>`, the full value in its title). */
export function coinCard(page: Page, outpoint: string): Locator {
  return page.getByTestId('utxo-row').filter({ has: page.locator(`[data-testid="utxo-row-outpoint"][title="${outpoint}"]`) }).first();
}

/**
 * A mint paid by a coin the SDK refuses outright: `sentence`, the SDK's
 * refusal, stands before the disabled button beside "Choose another coin", and
 * no other coin is taken in its place. The person then picks another coin by
 * hand; returns that coin's outpoint, the one the mint spends.
 */
export async function expectCatCoinRefusedThenPickAnother(page: Page, catOutpoint: string, sentence: string): Promise<string> {
  const reason = page.getByTestId('mint-blocked-reason');
  await expect(reason).toHaveText(`${sentence} Choose another coin`);
  await expect(page.getByTestId('mint-cat-button')).toBeDisabled();
  await reason.getByTestId('funding-refusal-choose-coin').click();
  const other = page.getByTestId('utxo-row').filter({ hasNot: page.locator(`[data-testid="utxo-row-outpoint"][title="${catOutpoint}"]`) }).first();
  const otherOutpoint = await other.getByTestId('utxo-row-outpoint').getAttribute('title');
  if (!otherOutpoint) { throw new Error('the other coin card names no outpoint'); }
  await other.getByTestId('utxo-row-pick').click();
  await expect(reason).toHaveCount(0);
  return otherOutpoint;
}
