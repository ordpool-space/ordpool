import { test, expect } from '@playwright/test';
import { feeRateInputError, parseFeeRateInput } from 'ordpool-sdk';
import { visit } from './form-harness';

/**
 * The fee field reads what a person types with the SDK's `parseFeeRateInput`
 * and shows the SDK's `feeRateInputError` under it, the words every family
 * page shows. A comma is a decimal point; anything that is not a number as a
 * whole ("1.5abc") is no rate.
 */

const FIELDS = [
  { name: 'CAT-21 mint', path: '/cat21-mint', fee: 'cat21-fee-rate' },
  { name: 'inscribe', path: '/inscribe', fee: 'inscribe-fee-rate' },
];

const TYPED = ['1,5', '1.5abc', '', '0.05', '2000'];

for (const field of FIELDS) {
  test(`${field.name}: the fee field's message is the SDK's for what was typed`, async ({ page }) => {
    await visit(page, field.path, { wallet: false });
    const input = page.getByTestId(field.fee);
    const message = page.locator('.feedback-error').filter({ hasText: /fee rate|sat\/vB/ });
    for (const raw of TYPED) {
      await input.fill(raw);
      const expected = feeRateInputError(parseFeeRateInput(raw));
      if (expected === null) {
        await expect(message, `"${raw}" is a usable rate`).toHaveCount(0);
      } else {
        await expect(message, `"${raw}"`).toHaveText(expected);
      }
    }
  });
}
