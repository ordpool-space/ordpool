import { test, expect } from '@playwright/test';
import * as path from 'node:path';
import { textFile, visit } from './form-harness';

/**
 * A coin card with a long amount and its value stays inside the form's column
 * on a narrow phone, its badge included. The line may break before the value,
 * never inside a number. A card grows with its text and the page cuts it off
 * without a side scroll, so everything is measured against the screen and the
 * card's own section, not against the card.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/coin-amount-width');

for (const width of [320, 390]) {
  for (const form of ['/cat21-mint', '/inscribe']) {
    for (const coins of ['clean', 'large', 'huge'] as const) {
      test(`${form}: the amount of a ${coins} coin stays inside its card (${width})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await visit(page, form, { wallet: true, coins, rate: 'high' });
        if (form === '/inscribe') {
          await page.getByTestId('inscribe-file-input').setInputFiles(textFile('amount.txt'));
        }
        await page.locator('details[data-testid$="cost-details"] > summary').click();
        await page.getByTestId('coin-list-toggle').click();
        const card = page.getByTestId('utxo-row').first();
        await expect(card.getByTestId('utxo-row-amount')).toContainText('($');
        await card.screenshot({ path: `${SHOTS}/${width}${form.replace('/', '-')}-${coins}.png` });
        const box = await card.evaluate((c) => {
          const section = c.closest('[data-form-section]') as HTMLElement;
          // The lock around the fields has `display: contents`, so no box: the column is the first ancestor with one.
          let around = section.parentElement;
          while (around && getComputedStyle(around).display === 'contents') { around = around.parentElement; }
          const column = Math.min(around?.getBoundingClientRect().right ?? Infinity, document.documentElement.clientWidth);
          const text = c.querySelector('[data-testid="utxo-row-amount"]') as HTMLElement;
          const range = document.createRange();
          range.selectNodeContents(text);
          const tag = c.querySelector('.mint-coin-tag') as HTMLElement | null;
          return {
            column,
            card: c.getBoundingClientRect().right,
            amount: Math.max(...[...range.getClientRects()].map((r) => r.right)),
            tagLeft: tag ? tag.getBoundingClientRect().left : column,
            tagBelow: tag !== null && tag.getBoundingClientRect().top >= text.getBoundingClientRect().bottom - 1,
            tagRight: tag ? tag.getBoundingClientRect().right : column,
            lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
            page: document.documentElement.scrollWidth,
            viewport: document.documentElement.clientWidth,
          };
        });
        expect(box.amount, JSON.stringify(box)).toBeLessThanOrEqual((box.tagBelow ? box.card : box.tagLeft) + 0.5);
        expect(box.card, JSON.stringify(box)).toBeLessThanOrEqual(box.column + 0.5);
        expect(box.tagRight, JSON.stringify(box)).toBeLessThanOrEqual(box.card + 0.5);
        expect(box.lines, JSON.stringify(box)).toBeLessThanOrEqual(2);
        expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
      });
    }
  }
}
