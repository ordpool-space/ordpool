import { test, expect } from '@playwright/test';
import { visit } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * The wallet menu reads in the one colour scheme of the site, whatever scheme
 * the browser keeps: its title and its rows at 4.5:1 on the ground they stand
 * on (FAMILY_UX, WCAG AA).
 */
for (const theme of ['default', 'contrast', 'softsimon', 'nymkappa']) {
  for (const width of [390, 1280]) {
    test(`the wallet menu reads at ${width} px with the ${theme} scheme kept in the browser`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => { localStorage.setItem('theme-preference', t); }, theme);
      await visit(page, '/about', { wallet: true });
      // Nothing waits for this wallet: electrs answers an address without unconfirmed transactions with an empty list.
      await page.route(/\/api\/address\/[^/]+\/txs/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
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
      // Another scheme would arrive as its own stylesheet.
      const names = await page.locator('head link[rel="stylesheet"]').evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).href.split('/').pop() ?? ''));
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((n) => /^(contrast|softsimon|nymkappa|bukele)\./.test(n))).toEqual([]);
    });
  }
}
