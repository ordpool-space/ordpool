import { test, expect } from '@playwright/test';
import { visit } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * The wallet menu reads in every colour scheme the site offers: its title and
 * its rows at 4.5:1 on the ground they stand on (FAMILY_UX, WCAG AA).
 */
for (const theme of ['default', 'contrast', 'softsimon', 'nymkappa']) {
  for (const width of [390, 1280]) {
    test(`the wallet menu reads in the ${theme} scheme at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => { localStorage.setItem('theme-preference', t); }, theme);
      await visit(page, '/about', { wallet: true });
      // Nothing waits for this wallet: electrs answers an address without unconfirmed transactions with an empty list.
      await page.route(/\/api\/address\/[^/]+\/txs/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
      // A scheme other than the default one arrives as its own stylesheet.
      const scheme = page.locator(`head link[rel="stylesheet"][media="all"][href*="${theme}."]`);
      await expect(scheme).toHaveCount(theme === 'default' ? 0 : 1);
      await page.getByTestId('connected-wallet-button').filter({ visible: true }).click();
      const menu = page.locator('.walletConnectPopover');
      for (const [name, el] of [
        ['title', menu.locator('.popover-header h4')],
        ['label', menu.locator('.label').first()],
        ['address', menu.locator('.address').first()],
        ['nothing waits', menu.getByTestId('pending-cats-none')],
      ] as const) {
        const pair = await settledPair(el);
        expect.soft(contrast(pair.fg, pair.bg), `${name} ${JSON.stringify(pair)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
}
