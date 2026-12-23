import type { Page } from '@playwright/test';
import type { makeWatchOnlyTestAccount } from 'ordpool-sdk/e2e';

export type WatchOnlyAccount = ReturnType<typeof makeWatchOnlyTestAccount>;

/** Connects the account by its pasted tpub, as Taproot. A reload forgets a watch-only wallet, so this is needed after each one. */
export async function connectWatchOnly(page: Page, account: WatchOnlyAccount): Promise<void> {
  await page.getByTestId('connect-wallet-trigger').first().click();
  await page.getByTestId('wallet-connect-xpub').click();
  await page.getByTestId('xpub-connect-input').fill(account.accountExtendedPublicKey);
  await page.getByTestId('xpub-connect-scan').click();
  await page.getByTestId('xpub-script-type').selectOption({ label: 'Taproot (P2TR), recommended for cats' });
  await page.getByTestId('xpub-connect-scan').click();
  await page.getByTestId('xpub-connect-confirm').click();
}
