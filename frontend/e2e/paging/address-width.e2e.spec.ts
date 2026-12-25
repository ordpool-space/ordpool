import { expect, Page, test } from '@playwright/test';
import { ADDRESS, setUpPaging } from './paging-harness';

/**
 * The address page does not overflow a phone. Its longest string is the address
 * itself in the title and in every row link; floored at 360 px (styles-ordpool-
 * overrides1.scss), the document is never wider than a 360 or 390 px window.
 * scrollWidth is the right metric: a desktop scrollbar shrinks clientWidth by
 * its own width, which is not a sideways scroll.
 */
async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

for (const width of [390, 360]) {
  test(`the address page does not overflow a ${width} px page`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await setUpPaging(page);
    await page.goto(`/address/${ADDRESS}`);
    await expect(page.getByTestId('address-tx-total')).toBeVisible();
    expect(await overflow(page), `the address ${ADDRESS} fits ${width} px`).toBeLessThanOrEqual(0);
    await testInfo.attach(`address-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}
