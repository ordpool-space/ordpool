import { test, expect } from '@playwright/test';
import { visit, textFile } from './form-harness';
import { brandToggleProblem, settledPair } from '../shared/contrast';

/**
 * Two promises of the inscribe form that need the rendered page.
 *
 * The mode switch, File / Batch / Delegate (FAMILY_UX "White on Bitcoin orange
 * is the brand"): in every position the labels are white, the chosen tile is
 * filled Bitcoin orange and its ground is 3:1 apart from the others', so the
 * choice shows by its fill.
 *
 * Every amount the visitor pays carries its fiat value when the live rate is
 * known: the submit button's total shows the same fiat amount as the cost line.
 */

test.describe('inscribe: the mode switch in every position', () => {
  test('white labels, the chosen tile filled Bitcoin orange and 3:1 apart from the others', async ({ page }) => {
    await visit(page, '/inscribe', { wallet: false });
    const modes = ['file', 'batch', 'delegate'];
    for (const chosen of modes) {
      const on = page.getByTestId(`inscribe-mode-${chosen}`);
      await on.click();
      await expect(on).toHaveAttribute('aria-pressed', 'true');
      for (const other of modes.filter((m) => m !== chosen)) {
        const onPair = await settledPair(on);
        const offPair = await settledPair(page.getByTestId(`inscribe-mode-${other}`));
        expect(brandToggleProblem(onPair, offPair), `${chosen} vs ${other}`).toBeNull();
      }
    }
  });

  test('each tile shows its own input: a dropzone, the batch list, the delegate id', async ({ page }) => {
    await visit(page, '/inscribe', { wallet: false });
    await expect(page.getByTestId('inscribe-file-input')).toHaveCount(1);
    await page.getByTestId('inscribe-mode-batch').click();
    await expect(page.getByTestId('inscribe-batch-input')).toHaveCount(1);
    await expect(page.getByTestId('inscribe-file-input')).toHaveCount(0);
    await page.getByTestId('inscribe-mode-delegate').click();
    await expect(page.getByTestId('inscribe-delegate-id')).toBeVisible();
    await expect(page.getByTestId('inscribe-batch-input')).toHaveCount(0);
    await page.getByTestId('inscribe-mode-file').click();
    await expect(page.getByTestId('inscribe-file-input')).toHaveCount(1);
    await expect(page.getByTestId('inscribe-delegate-id')).toHaveCount(0);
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
