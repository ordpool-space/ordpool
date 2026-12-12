import { test, expect } from '@playwright/test';
import { visit, textFile } from './form-harness';
import { contrast, renderedPair } from '../shared/contrast';

/**
 * Two promises of the inscribe form that need the rendered page.
 *
 * The Single / Batch switch (FAMILY_UX "A status label must read on the ground
 * it sits on"): each label reaches 4.5:1 on its own composited ground, in both
 * positions of the switch, and the chosen option's ground differs from the
 * other's by 3:1, so the choice is visible without reading the words.
 *
 * Every amount the visitor pays carries its fiat value when the live rate is
 * known: the submit button's total shows the same fiat amount as the cost line.
 */

test.describe('inscribe: the Single / Batch switch reads in both positions', () => {
  test('each label 4.5:1, the chosen ground 3:1 apart from the other', async ({ page }) => {
    await visit(page, '/inscribe', { wallet: false });
    const single = page.getByTestId('inscribe-batch-mode-single');
    const batch = page.getByTestId('inscribe-batch-mode-batch');
    for (const [chosen, other, click] of [[single, batch, null], [batch, single, batch]] as const) {
      if (click) { await click.click(); }
      await expect.poll(async () => (await renderedPair(chosen)).bg.join()).not.toBe((await renderedPair(other)).bg.join());
      const on = await renderedPair(chosen);
      const off = await renderedPair(other);
      const report = `chosen ${JSON.stringify(on)} vs other ${JSON.stringify(off)}`;
      expect(contrast(on.fg, on.bg), report).toBeGreaterThanOrEqual(4.5);
      expect(contrast(off.fg, off.bg), report).toBeGreaterThanOrEqual(4.5);
      expect(contrast(on.bg, off.bg), report).toBeGreaterThanOrEqual(3);
    }
  });
});

test('inscribe: the submit button shows the total with its fiat value, the same as the cost line', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: true });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('one.txt'));
  const price = page.getByTestId('inscribe-total-cost').getByTestId('cost-price');
  await expect(price).toContainText(/\(\S*\d[^)]*\)/);
  const fiat = (await price.innerText()).match(/\(([^)]+)\)/)?.[1];
  expect(fiat, 'the cost line carries a fiat amount').toBeTruthy();
  await expect(page.getByTestId('inscribe-btn')).toContainText(`(${fiat})`);
});
