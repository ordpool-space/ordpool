import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { textFile, visit } from './form-harness';

/**
 * ord takes the reads and never answers. The SDK waits once for the time limit
 * of a read and gives the next coins and the one it would pick a short last try
 * each, then it stops asking: the coins it asked about could not be checked, the
 * others are not scanned.
 * Both forms then lock the button, say why, and offer a check on every coin.
 * Once ord answers again, checking one coin that was never asked about unlocks
 * the form. The page's clock is moved on, so nobody waits in real time.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/silent-index');

const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-an-unchecked-coin.txt')) },
];

for (const form of FORMS) {
  test(`${form.name}: a silent index is waited for once, and one check unlocks the form when it answers again`, async ({ page }) => {
    let silent = true;
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.clock.install();
    await visit(page, form.path, { wallet: true, coins: 'twelve', isIndexSilent: () => silent });
    await form.prepare(page);
    await expect(page.getByTestId('funding-scanning-reason')).toBeVisible();
    await expect(page.getByTestId(form.button)).toBeDisabled();

    // READ_TIMEOUT_MS of the SDK, then LAST_TRY_MS twice: for the next coins, and for the one the page would pick.
    await page.clock.runFor(31_000);
    await page.clock.runFor(21_000);

    const warning = page.getByTestId('funding-warning');
    await expect(warning).toHaveAttribute('data-cause', 'unknown-content');
    await expect(warning.getByTestId('funding-warning-assets')).toHaveText('What it carries could not be checked.');
    await expect(page.getByTestId(form.button)).toBeDisabled();

    // The second group of coins shows "Checking" until its own reads run out.
    await page.clock.runFor(10_000);
    const rows = page.getByTestId('utxo-row');
    await expect(rows).toHaveCount(12);
    const failed = page.locator('[data-testid="utxo-row"][data-bucket="failed"]');
    const unscanned = page.locator('[data-testid="utxo-row"][data-bucket="unscanned"]');
    await expect(unscanned.first().getByTestId('utxo-row-scan')).toHaveText('Check');
    await expect(failed.first().getByTestId('utxo-row-scan')).toHaveText('Check again');
    await expect(failed).toHaveCount(10);
    await expect(unscanned).toHaveCount(2);

    for (const width of [1280, 390, 360]) {
      await page.setViewportSize({ width, height: 1000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/${form.name}-${width}.png`, fullPage: true });
    }

    silent = false;
    await unscanned.first().getByTestId('utxo-row-scan').click();
    await expect(warning).toHaveCount(0);
    await expect(page.getByTestId(form.button)).toBeEnabled();
    await page.screenshot({ path: `${SHOTS}/${form.name}-unlocked-360.png`, fullPage: true });
  });
}

/**
 * Someone who picks a coin themselves while ord is silent. The page has asked
 * about its coins since it opened, so the picked one is read next, then the
 * confirmation appears, and ticking it unlocks the button without another read.
 * The limits are those of the SDK (one read time limit plus the last tries).
 */
const STEP_MS = 5_000;
const WARNING_MS = 50_000;
const CONFIRMATION_MS = 100_000;

/** Move the page's clock on in steps until `isDone`; how far it was moved, or Infinity when that took more than one step past `limit`. */
async function moveClockUntil(page: Page, isDone: () => Promise<boolean>, limit: number): Promise<number> {
  let moved = 0;
  while (moved <= limit && !(await isDone())) {
    await page.clock.runFor(STEP_MS);
    moved += STEP_MS;
    // Real time for the page to render what the step released.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  }
  return (await isDone()) ? moved : Infinity;
}

for (const form of FORMS) {
  for (const coins of ['thirty-small', 'twelve'] as const) {
    test(`${form.name}: a coin picked while the index is silent can be confirmed and used, ${coins}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 1000 });
      await page.clock.install();
      await visit(page, form.path, { wallet: true, coins, isIndexSilent: () => true });
      await form.prepare(page);
      await expect(page.getByTestId('funding-scanning-reason')).toBeVisible();

      const warning = page.getByTestId('funding-warning');
      expect(await moveClockUntil(page, () => warning.isVisible(), WARNING_MS)).toBeLessThanOrEqual(WARNING_MS + STEP_MS);
      await expect(warning).toHaveAttribute('data-cause', 'unknown-content');

      await page.locator('[data-testid="utxo-row"][data-bucket="unscanned"]').first().getByTestId('utxo-row-pick').click();
      const check = page.getByTestId(`${form.name}-consent-check-0`);
      expect(await moveClockUntil(page, () => check.isVisible(), CONFIRMATION_MS)).toBeLessThanOrEqual(CONFIRMATION_MS + STEP_MS);
      await expect(check).not.toBeChecked();
      await expect(page.getByTestId(form.button)).toBeDisabled();

      // The clock is not moved from here on.
      await check.check();
      await expect(page.getByTestId(form.button)).toBeEnabled();
      await page.screenshot({ path: `${SHOTS}/${form.name}-picked-${coins}-390.png`, fullPage: true });
    });
  }
}
