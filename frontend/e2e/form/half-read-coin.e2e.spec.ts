import { expect, Page, test } from '@playwright/test';
import * as path from 'node:path';
import { keepNumbersOnOneLine, shortenIdentifier } from 'ordpool-sdk';
import { INSCRIBED_COIN_INSCRIPTION, textFile, visit } from './form-harness';

/**
 * One index answers for the paying coin, the other one fails. What was read is
 * not all there may be: whoever picks this coin confirms both, what it is known
 * to carry and that the rest could not be checked. Without the tick nothing is sent.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/half-read-coin');
const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', made: 'cat', prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', made: 'inscription', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-a-half-read-coin.txt')) },
];
const COINS = [
  { told: 'an inscription, cat21-ord fails', coins: 'inscribed-fee', failingIndex: 'cat21-ord', read: `Inscription ${shortenIdentifier(INSCRIBED_COIN_INSCRIPTION)}` },
  { told: 'a cat, ord fails', coins: 'cat-only', failingIndex: 'ord', read: 'Cat #0' },
] as const;

for (const form of FORMS) {
  for (const { told, coins, failingIndex, read } of COINS) {
    for (const width of [360, 390, 1280]) {
      test(`${form.name}, ${told}: the box names what was read and says that the rest was not (${width})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await visit(page, form.path, { wallet: true, coins, failingIndex });
        await form.prepare(page);
        await expect(page.getByTestId('funding-warning')).toHaveAttribute('data-cause', 'unknown-content', { timeout: 20_000 });
        await expect(page.getByTestId(form.button)).toBeDisabled();

        await page.getByTestId('utxo-row-pick').click();
        const box = page.getByTestId(`${form.name}-consent`);
        await expect(box).toBeVisible();
        // Both under one tick: what is known, then that it is not all there may be.
        expect(await box.getByTestId(`${form.name}-consent-statement`).evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))).toEqual([
          keepNumbersOnOneLine(`I know that this coin carries ${read}, but not on which of its sats, so the new ${form.made} may go onto it, and it goes to the miner as fee, where it is lost.`),
          'I know that the contents of this coin could not be checked, and whatever is on it goes to the miner as fee, where it is lost.',
        ]);
        await expect(box.locator('input[type="checkbox"]')).toHaveCount(1);
        await expect(page.getByTestId(form.button)).toBeDisabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${form.name}-${coins}-${width}.png` });

        await box.locator('input[type="checkbox"]').check();
        await expect(page.getByTestId(form.button)).toBeEnabled();
      });
    }
  }
}
