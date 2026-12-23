import { expect, type Page } from '@playwright/test';
import type { makeWatchOnlyTestAccount } from 'ordpool-sdk/e2e';
import { connectedWalletButton } from './payment-address';

export type WatchOnlyAccount = ReturnType<typeof makeWatchOnlyTestAccount>;

/** Connects the account by its pasted tpub, as Taproot. The page remembers it across a reload, until `disconnectWallet`. */
export async function connectWatchOnly(page: Page, account: WatchOnlyAccount): Promise<void> {
  await page.getByTestId('connect-wallet-trigger').first().click();
  await page.getByTestId('wallet-connect-xpub').click();
  await page.getByTestId('xpub-connect-input').fill(account.accountExtendedPublicKey);
  await page.getByTestId('xpub-connect-scan').click();
  await page.getByTestId('xpub-script-type').selectOption({ label: 'Taproot (P2TR), recommended for cats' });
  await page.getByTestId('xpub-connect-scan').click();
  await page.getByTestId('xpub-connect-confirm').click();
}

export async function disconnectWallet(page: Page): Promise<void> {
  await connectedWalletButton(page).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByTestId('connect-wallet-trigger')).toBeVisible();
}
