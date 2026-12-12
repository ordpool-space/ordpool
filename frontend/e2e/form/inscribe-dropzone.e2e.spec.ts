import { test, expect } from '@playwright/test';
import { visit } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * The /inscribe dropzone says what it takes before a file is chosen: an upload
 * icon, the common formats, that JavaScript is refused, and the size cap. The
 * hint is read on its own ground (FAMILY_UX 4.5:1).
 */
test('the dropzone names the formats and the cap, readable', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: false });
  const formats = page.getByTestId('inscribe-formats');
  await expect(formats).toHaveText('PNG, JPEG, GIF, WEBP, SVG, HTML, TXT, JSON, PDF, MP4 and more (no JavaScript), at most 350 KB');
  await expect(page.locator('.mint-dropzone .mint-dropzone-icon').first()).toBeVisible();
  const pair = await settledPair(formats);
  expect(contrast(pair.fg, pair.bg), JSON.stringify(pair)).toBeGreaterThanOrEqual(4.5);
});
