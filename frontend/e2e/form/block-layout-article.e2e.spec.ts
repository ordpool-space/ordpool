import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/** The article on the block layouts, /block-layout: reached from the footer, its demo, and its fit on a phone. */

test('the footer leads to the article', async ({ page }) => {
  await visit(page, '/about', { wallet: false });
  await page.getByTestId('footer-block-layout').click();
  await expect(page).toHaveURL(/\/block-layout$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How a block is laid out');
});

test('the demo plays to the end, and works from the keyboard', async ({ page }) => {
  await visit(page, '/block-layout', { wallet: false });
  const squares = page.getByTestId('demo-drawing').locator('.square');
  await expect(squares).toHaveCount(15);

  await page.getByTestId('demo-step').focus();
  await page.keyboard.press('Enter');
  await expect(squares).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(squares).toHaveCount(2);

  await page.getByTestId('demo-play').press('Enter');
  await expect(page.getByTestId('demo-pause')).toBeVisible();
  await expect(squares).toHaveCount(15);
  await expect(page.getByTestId('demo-play')).toBeVisible();

  await page.getByTestId('demo-bitmap').press('Enter');
  await expect(page.getByTestId('demo-row-7')).toContainText('800 BTC on the move');
  const edge = (n: number) => squares.and(page.locator(`[data-number="${n}"]`)).locator('rect').evaluate((r) => r.getBoundingClientRect().width);
  expect(await edge(7)).toBeGreaterThan(5 * await edge(11));
});

for (const width of [1280, 390, 375, 360, 320]) {
  test(`every table fits its column at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await visit(page, '/block-layout', { wallet: false });
    const tables = page.locator('app-block-layout-article .table-responsive');
    await expect(tables).toHaveCount(3);
    expect(await tables.evaluateAll((all) => all.map((t) => t.scrollWidth - t.clientWidth))).toEqual([0, 0, 0]);
  });
}
