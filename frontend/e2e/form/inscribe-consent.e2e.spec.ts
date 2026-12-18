import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { visit, textFile, INSCRIBED_COIN_INSCRIPTION } from './form-harness';

/**
 * Inscribing onto a rare sat that already carries an inscription (ordpool-sdk
 * 6002322): the picker names what goes along and keeps "Inscribe here", and
 * after the pick one checkbox, unticked, carries the SDK's reinscription
 * statement word for word before the button, which waits for the tick. The
 * inscription goes to the wallet's own ordinals address, so the statement ends
 * at the inscription id. Every state is saved as a screenshot at 1280 and 390.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/inscribe-consent');
const STATEMENT = `I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${INSCRIBED_COIN_INSCRIPTION}.`;

async function pickTheInscribedRareSat(page: Page): Promise<void> {
  await visit(page, '/inscribe', { wallet: true, coins: 'rare-inscribed' });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('onto-a-rare-sat.txt'));
  await page.getByTestId('inscribe-advanced').locator('summary').click();
  await page.getByTestId('inscribe-raresat-scan').click();
  await expect(page.getByTestId('inscribe-raresat-warning-0')).toBeVisible();
}

for (const width of [1280, 390]) {
  test(`a reinscription is confirmed by one checkbox before the button (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await pickTheInscribedRareSat(page);

    const row = page.getByTestId('inscribe-raresat-row-0');
    await expect(row.getByTestId('inscribe-raresat-pick-0')).toHaveText('Inscribe here');
    await expect(page.getByTestId('inscribe-raresat-warning-sentence-0')).toHaveText('You confirm this on the next step.');
    // The chosen sat's own line stays; what the warning repeats stands once, below it.
    await expect(page.getByTestId('inscribe-raresat-content-0').locator('li')).toHaveText(['Rare sat from block 2016']);
    await row.screenshot({ path: `${SHOTS}/${width}-01-picker-row.png` });

    await row.getByTestId('inscribe-raresat-pick-0').click();
    const check = page.getByTestId('inscribe-consent-check-0');
    await expect(check).toBeVisible();
    await expect(check).not.toBeChecked();
    await expect(page.getByTestId('inscribe-consent-statement')).toHaveText([STATEMENT]);
    const button = page.getByTestId('inscribe-btn');
    await expect(button).toBeDisabled();
    // No refusal sentence beside the checkbox: the confirmation is the next step.
    await expect(page.getByTestId('inscribe-blocked-reason')).toHaveCount(0);
    // The statement wraps inside its box at every width, the id included.
    const statement = page.getByTestId('inscribe-consent-statement');
    const box = await statement.evaluate((e) => ({ text: e.getBoundingClientRect().right, column: (e.closest('[data-form-section="action"]') as HTMLElement).getBoundingClientRect().right, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
    expect(box.text, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
    expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
    const action = page.locator('[data-form-section="action"]');
    await action.screenshot({ path: `${SHOTS}/${width}-02-unticked.png` });

    await check.check();
    await expect(button).toBeEnabled();
    await action.screenshot({ path: `${SHOTS}/${width}-03-ticked.png` });

    await check.uncheck();
    await expect(button).toBeDisabled();
  });
}
