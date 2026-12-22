import { test, expect } from '@playwright/test';
import * as path from 'node:path';
import { LEATHER, textFile, visit } from './form-harness';

/**
 * No coin of the wallet pays: the SDK's sentence says how much is missing and
 * names the address to fund in full, the address is one click away from the
 * clipboard, and the button stays off.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/no-coin-pays');

for (const width of [1280, 390]) {
  for (const form of [
    { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button' },
    { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn' },
  ]) {
    test(`${form.name}: says what is missing and copies the address to fund (${width})`, async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.setViewportSize({ width, height: 1000 });
      await visit(page, form.path, { wallet: true, coins: 'small' });
      if (form.name === 'inscribe') {
        await page.getByTestId('inscribe-file-input').setInputFiles(textFile('nothing-pays-for-this.txt'));
      }
      const message = page.getByTestId('funding-insufficient-message');
      await expect(message).toContainText(LEATHER.paymentAddress as string);
      await expect(page.getByTestId(form.button)).toBeDisabled();
      const box = await message.evaluate((e) => ({ right: e.getBoundingClientRect().right, column: (e.closest('[data-form-section]') as HTMLElement).getBoundingClientRect().right, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
      expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
      expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
      await page.getByTestId('funding-insufficient-copy').click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LEATHER.paymentAddress);
      await page.locator('[data-form-section]').filter({ has: message }).screenshot({ path: `${SHOTS}/${width}-${form.name}.png` });
    });
  }
}
