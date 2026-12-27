import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { textFile, visit, Visit } from './form-harness';

/**
 * A wallet with one address for everything never spends a coin with assets
 * unasked. Before the person picks one, the warning says what the pick would do
 * to the assets on it: they stay, they leave, some of them leave, or, where the
 * SDK could not follow them, only what may happen. Each state on the desktop and
 * on two phone widths, saved as a screenshot.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/warning-before-choice');

const STATES: { name: string; coins: Visit['coins']; sentence: string }[] = [
  { name: 'stay', coins: 'inscribed-only', sentence: 'They stay yours when you pay with this coin.' },
  { name: 'leave', coins: 'inscribed-fee', sentence: 'When you pay with this coin, they leave your wallet and go to whoever this transaction pays or to the miners. You are asked to confirm that after you pick it.' },
  { name: 'some-leave', coins: 'many-only', sentence: 'When you pay with this coin, some of them leave your wallet and go to whoever this transaction pays or to the miners. The others stay yours. You are asked to confirm the ones that leave after you pick it.' },
  { name: 'not-followed', coins: 'cat-only', sentence: 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.' },
];

const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-a-coin-with-assets.txt')) },
];

for (const form of FORMS) {
  for (const state of STATES) {
    test(`${form.name}: the warning before the choice, ${state.name}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 1000 });
      await visit(page, form.path, { wallet: 'one-address', coins: state.coins });
      await form.prepare(page);
      const warning = page.getByTestId('funding-warning');
      await expect(warning.getByTestId('funding-notice-heading')).toHaveText('Choose a coin for this payment');
      await expect(warning.getByTestId('funding-notice-sentence')).toHaveText(state.sentence);
      await expect(warning.getByTestId('funding-notice-layout')).toHaveText('Your wallet keeps bitcoin and assets at one address.');
      await expect(page.getByTestId(form.button)).toBeDisabled();
      for (const width of [1280, 390, 360]) {
        await page.setViewportSize({ width, height: 1000 });
        const box = await warning.evaluate((e) => ({ inner: e.scrollWidth, outer: e.clientWidth, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
        expect(box.inner, JSON.stringify(box)).toBeLessThanOrEqual(box.outer);
        expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
        await warning.screenshot({ path: `${SHOTS}/${form.name}-${state.name}-${width}.png` });
      }
      await page.screenshot({ path: `${SHOTS}/${form.name}-${state.name}-360-page.png`, fullPage: true });
    });
  }
}
