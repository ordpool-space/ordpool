import { test, expect } from '@playwright/test';

/**
 * The "Block order" help link ("?") on the mempool-block layout, at phone
 * width, must stay tappable. The fee distribution graph sits directly above it
 * and, drawn past its box, overflows onto the link and swallows the tap. The
 * mount (e2e/block-layout-tap) renders the real graph in a box the size of the
 * real column with the real "?" switch beneath it; Playwright's click fails if
 * anything intercepts the pointer, so an overflowing graph turns this red.
 */

/** A 64-digit txid from a number, so the set is the same on every run. */
const txid = (n: number): string => n.toString(16).padStart(8, '0').repeat(8);

/** A mempool-like set over a spread of fee rates, so the graph has a curve. */
function transactions(count: number): { txid: string; fee: number; vsize: number; value: number }[] {
  const out = [];
  for (let i = 0; i < count; i++) {
    const vsize = 140 + (i % 7) * 60;
    const rate = 0.15 + (i % 40) * 1.0; // from sub-1 sat/vB upward, like today's mempool
    out.push({ txid: txid(i + 1), fee: Math.round(vsize * rate), vsize, value: 0 });
  }
  return out;
}

test('the "?" help link is tappable, not covered by the fee distribution graph above it', async ({ page }) => {
  await page.addInitScript(`window.__feeGraphFixture = ${JSON.stringify({ transactions: transactions(200) })};`);
  await page.goto('/e2e/block-layout-tap');

  await expect(page.locator('app-fee-distribution-graph svg')).toBeVisible();
  const link = page.locator('[data-testid="block-layout-explain"]');
  await expect(link).toBeVisible();

  // Fails with "intercepts pointer events" if the graph overflows onto the link.
  await link.click();
  await expect(page).toHaveURL(/\/block-layout(\/|$|\?|#)/);
});
