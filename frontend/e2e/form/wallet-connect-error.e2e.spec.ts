import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/**
 * A failed wallet connection shows WHY in the dialog instead of closing it
 * silently. The form harness gives Leather a provider that throws on every
 * request, so clicking its row fails the connect; the dialog must stay open and
 * render the reason at data-testid="wallet-connect-error". This proves the
 * message is really in the DOM, not just set on a field.
 */
test('a failed connect renders the error in the open dialog', async ({ page }) => {
  await visit(page, '/block-layout', { wallet: false });

  await page.getByRole('button', { name: 'Connect a wallet' }).first().click();
  await expect(page.locator('ngb-modal-window')).toBeVisible();

  await page.getByTestId('wallet-connect-leather').click();

  const error = page.getByTestId('wallet-connect-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText(/Connection failed/);
  await expect(page.locator('ngb-modal-window')).toBeVisible(); // not silently closed
});
