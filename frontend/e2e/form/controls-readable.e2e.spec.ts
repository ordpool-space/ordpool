import { test, expect } from '@playwright/test';
import { visit, textFile } from './form-harness';
import { contrast, settledPair } from '../shared/contrast';

/**
 * Controls on the forms, measured on the rendered page (FAMILY_UX):
 * - a grey outline button's label reads at 4.5:1 on its ground;
 * - an outline button keeps a white label when hover fills it with Bitcoin
 *   orange ("White on Bitcoin orange is the brand"; hover never darkens it);
 * - no fee tile is dimmed: every segment shows its label at full strength.
 */

const white = (c: [number, number, number]) => c.every((v) => v >= 250);

test('grey outline buttons on /inscribe read at 4.5:1', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: false });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('one.txt'));
  const choose = page.getByRole('button', { name: 'Choose a different file' });
  await page.locator('[data-testid="inscribe-advanced"] > summary').click();
  const addTrait = page.getByTestId('inscribe-trait-add');
  for (const [name, el] of [['Choose a different file', choose], ['+ Add trait', addTrait]] as const) {
    const pair = await settledPair(el);
    expect(contrast(pair.fg, pair.bg), `${name} ${JSON.stringify(pair)}`).toBeGreaterThanOrEqual(4.5);
  }
});

test('hover fills an outline button with orange and keeps the label white', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: false });
  // The mode tile (btn-outline-primary) and an outline-info button like Details or Hide diagram.
  // Through the locator, which waits until the form is there to take the button.
  await page.locator('app-inscribe-mint').evaluate((form) => {
    const b = document.createElement('button');
    b.className = 'btn btn-outline-info btn-sm';
    b.textContent = 'Details';
    b.setAttribute('data-testid', 'probe-outline-info');
    form.prepend(b);
  });
  for (const id of ['inscribe-mode-batch', 'probe-outline-info']) {
    const el = page.getByTestId(id);
    await el.hover();
    const pair = await settledPair(el);
    expect(white(pair.fg), `${id} on hover: ${JSON.stringify(pair)}`).toBe(true);
    expect(pair.bg.join(), `${id} on hover fills orange`).toBe('255,153,0');
  }
});

test('no fee tile is dimmed', async ({ page }) => {
  await visit(page, '/inscribe', { wallet: false });
  const strips = page.getByTestId('fee-tile').locator('.mint-fee-strip');
  await expect(strips).toHaveCount(4);
  const opacities = await strips.evaluateAll((els) => els.map((e) => getComputedStyle(e).opacity));
  expect(opacities).toEqual(['1', '1', '1', '1']);
});
