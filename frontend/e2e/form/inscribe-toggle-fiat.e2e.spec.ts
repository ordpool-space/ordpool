import { test, expect } from '@playwright/test';
import { visit, textFile } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * Two promises of the inscribe form that need the rendered page.
 *
 * The mode switch, File / Batch / Delegate (FAMILY_UX "A status label must
 * read on the ground it sits on"): each label reaches 4.5:1 on its own
 * composited ground, in every position of the switch, and the chosen option's
 * ground differs from the others' by 3:1, so the choice is visible without
 * reading the words.
 *
 * Every amount the visitor pays carries its fiat value when the live rate is
 * known: the submit button's total shows the same fiat amount as the cost line.
 */

test.describe('inscribe: the mode switch reads in every position', () => {
  test('each label 4.5:1, the chosen ground 3:1 apart from the others', async ({ page }) => {
    await visit(page, '/inscribe', { wallet: false });
    const modes = ['file', 'batch', 'delegate'];
    for (const chosen of modes) {
      const on = page.getByTestId(`inscribe-mode-${chosen}`);
      await on.click();
      await expect(on).toHaveAttribute('aria-pressed', 'true');
      for (const other of modes.filter((m) => m !== chosen)) {
        const onPair = await settledPair(on);
        const offPair = await settledPair(page.getByTestId(`inscribe-mode-${other}`));
        const report = `${chosen} ${JSON.stringify(onPair)} vs ${other} ${JSON.stringify(offPair)}`;
        expect(contrast(onPair.fg, onPair.bg), report).toBeGreaterThanOrEqual(4.5);
        expect(contrast(offPair.fg, offPair.bg), report).toBeGreaterThanOrEqual(4.5);
        expect(contrast(onPair.bg, offPair.bg), report).toBeGreaterThanOrEqual(3);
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
