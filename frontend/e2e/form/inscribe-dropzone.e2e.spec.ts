import { test, expect } from '@playwright/test';
import { visit, textFile } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * What /inscribe says before anyone pays: the dropzone names what it takes (an
 * upload icon, the common formats, that JavaScript is refused, the size cap),
 * and the price says the page adds no fee of its own. Each text is read on its
 * own ground (FAMILY_UX 4.5:1).
 */
test('the dropzone names the formats and the cap, readable', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: false });
  const formats = page.getByTestId('inscribe-formats');
  await expect(formats).toHaveText('PNG, JPEG, GIF, WEBP, SVG, HTML, TXT, JSON, PDF, MP4 and more (no JavaScript), at most 350 KB');
  await expect(page.locator('.mint-dropzone .mint-dropzone-icon').first()).toBeVisible();
  const pair = await settledPair(formats);
  expect(contrast(pair.fg, pair.bg), JSON.stringify(pair)).toBeGreaterThanOrEqual(4.5);
});

/** The price says the page adds nothing: before and after a wallet connects. */
for (const wallet of [false, true]) {
  test(`the cost line says there is no service fee (${wallet ? 'connected' : 'before connecting'})`, async ({ page }) => {
    await visit(page, '/inscribe', { wallet });
    await page.getByTestId('inscribe-file-input').setInputFiles(textFile('one.txt'));
    const line = page.getByTestId('inscribe-no-service-fee');
    await expect(line).toHaveText('No service fee. You pay only the Bitcoin network fee.');
    const pair = await settledPair(line);
    expect(contrast(pair.fg, pair.bg), JSON.stringify(pair)).toBeGreaterThanOrEqual(4.5);
  });
}
