import { expect, BrowserContext, Page } from '@playwright/test';
import { approvalGate, PASSWORD_BY_WALLET, raceApprovalPopup, regtestServiceUrls, waitForApprovalPopup } from 'ordpool-sdk/e2e';
import { connectedWalletButton } from './payment-address';

/**
 * The Xverse steps a page spec takes before its own: unlock the vault in the
 * extension popup, and open a page connected by click. The vault and its
 * Regtest network come from the SDK's global-setup seed.
 */

const xverseConnectApproval = approvalGate({
  url: /^chrome-extension:\/\//,
  control: (p) => p.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first(),
});

/** Unlock the seeded Xverse vault in its popup page. */
export async function unlockXverse(context: BrowserContext, extensionId: string): Promise<void> {
  const primer = await context.newPage();
  await primer.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });
  await primer.waitForFunction(() => {
    const t = (document.body.innerText || '').toLowerCase();
    return t.includes('unlock') || t.includes('account 1');
  }, undefined, { polling: 250 });
  if (/unlock/i.test(await primer.locator('body').innerText())) {
    await primer.locator('input[type="password"]').first().fill(PASSWORD_BY_WALLET.xverse);
    await primer.getByRole('button', { name: /^unlock$/i }).first().click();
    await primer.waitForFunction(() => {
      const t = (document.body.innerText || '').toLowerCase();
      return t.includes('account 1') || t.includes('not now') || t.includes('zest') || t.includes('send');
    }, undefined, { polling: 250 });
  }
  await primer.close();
}

/**
 * Approve Xverse's connect popup. With `reloaded`, the app restores the wallet
 * from storage without asking Xverse, so the popup is approved only if Xverse
 * opens one anyway.
 */
export async function approveXverseConnect(context: BrowserContext, page: Page, knownPages: Set<Page>, reloaded: boolean): Promise<void> {
  let popup: Page;
  if (reloaded) {
    const race = await raceApprovalPopup({ context, knownPages, isApproval: xverseConnectApproval, noPopupState: connectedWalletButton(page) });
    if (race.outcome === 'no-popup') return;
    popup = race.page;
  } else {
    popup = await waitForApprovalPopup({ context, knownPages, isApproval: xverseConnectApproval });
  }
  await popup.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first().click();
  await expect(connectedWalletButton(page)).toBeVisible();
  await popup.close();
}

/** Open `pagePath` and connect Xverse by click, unless the app restored it already. */
export async function openConnectedXverse(context: BrowserContext, pagePath: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${regtestServiceUrls().app}${pagePath}`, { waitUntil: 'domcontentloaded' });
  const known = new Set(context.pages());
  const trigger = page.getByTestId('connect-wallet-trigger').first();
  await expect(connectedWalletButton(page).or(trigger)).toBeVisible();
  if (await trigger.isVisible()) {
    await trigger.click();
    await page.getByTestId('wallet-connect-xverse').click();
    await approveXverseConnect(context, page, known, false);
  }
  return page;
}

/** Reload `page` and keep Xverse connected. */
export async function reloadConnectedXverse(context: BrowserContext, page: Page): Promise<void> {
  const known = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveXverseConnect(context, page, known, true);
}
