import { test, expect, Locator, Page } from '@playwright/test';
import * as path from 'node:path';
import { keepNumbersOnOneLine, rareSatGroupInSentence, shortenIdentifier } from 'ordpool-sdk';
import { rareSatOutputFixture } from 'ordpool-sdk/testing';
import { visit, textFile, INSCRIBED_COIN_INSCRIPTION } from './form-harness';

/**
 * What the spend forms say about the sat the new output lands on, in the SDK's
 * words (ordpool-sdk 11f830e6), each state saved as a screenshot at 1280 and 390:
 *
 * - A reinscription onto a rare sat at the wallet's own ordinals address: both
 *   inscriptions and the rare sat stay the wallet's, so one info line naming
 *   all of them, no checkbox, the button on.
 * - A coin ord has not indexed, picked to pay: the sat the new inscription or
 *   cat lands on is unchecked, so the SDK's sentence stands above one unticked
 *   checkbox with its statement, beside "Choose another coin", and the button
 *   waits for the tick.
 * - A cat coin the scan cannot place, picked to pay a mint: refused outright, the SDK's sentence
 *   before the disabled button with "Choose another coin".
 * - That cat coin as the only covering coin: it stays the recommendation for
 *   want of another, carries no "Recommended" or "Best fit", and its row
 *   carries the SDK's refusal as its mark.
 * - An inscription on the paying coin's last sat, which the fee takes: one
 *   box whose statement names the shortened inscription id, the full one in the
 *   list beside it, kept inside the column at 390 px, Mint and Inscribe
 *   waiting for the tick.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/inscribe-consent');
/** The rare-inscribed coin opens on rareSatOutputFixture's sat, the first sat of block 2016 (ord rarity "rare"), which the SDK names beside the inscription. */
const PICKED_RARE = rareSatGroupInSentence([{ sat: String(rareSatOutputFixture().ord.sat_ranges[0][0]), block: 2016, kind: 'rare' }]);
const INFO = `The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(INSCRIBED_COIN_INSCRIPTION)}, which is also ${PICKED_RARE}. Both stay yours.`;
const UNCHECKED_STATEMENT = 'I know that the contents of this coin could not be checked, and whatever is on it goes to the miner as fee, where it is lost.';
const INSCRIBE_LEAD = 'The coin paying for this inscription could not be checked for what sits on the sat the new inscription goes onto. Confirm it below to use this coin.';
const MINT_LEAD = 'The coin paying for this mint could not be checked for what sits on the sat the new cat goes onto. Confirm it below to use this coin.';
/** The cat's cat21-ord record (the SDK's captured one) places it on another coin, so the scan cannot place it on this one. */
const CAT_REFUSAL = 'The coin paying for this mint carries Cat #0, which has no position on the coin, so it is not used.';

/** The element's text stays inside its form section's column, and the page never scrolls sideways. */
async function expectInsideColumn(el: Locator): Promise<void> {
  const box = await el.evaluate((e) => ({ text: e.getBoundingClientRect().right, column: (e.closest('[data-form-section]') as HTMLElement).getBoundingClientRect().right, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
  expect(box.text, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
  expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
}

/** Open the coin list from the cost Details ("Change") and pick the coin whose card is in `bucket`. */
async function pickCoin(page: Page, bucket: string): Promise<void> {
  await page.locator('details[data-testid$="cost-details"] > summary').click();
  await page.getByTestId('coin-list-toggle').click();
  await page.locator(`[data-testid="utxo-row"][data-bucket="${bucket}"] [data-testid="utxo-row-pick"]`).click();
}

for (const width of [1280, 390]) {
  test(`a reinscription to the wallet's own address is an info line, no checkbox (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/inscribe', { wallet: true, coins: 'rare-inscribed' });
    await page.getByTestId('inscribe-file-input').setInputFiles(textFile('onto-a-rare-sat.txt'));
    await page.getByTestId('inscribe-advanced').locator('summary').click();
    await page.getByTestId('inscribe-raresat-scan').click();
    await expect(page.getByTestId('inscribe-raresat-warning-0')).toBeVisible();

    const row = page.getByTestId('inscribe-raresat-row-0');
    await expect(row.getByTestId('inscribe-raresat-pick-0')).toHaveText('Inscribe here');
    await expect(page.getByTestId('inscribe-raresat-warning-sentence-0')).toHaveText('You confirm this on the next step.');
    // The chosen sat's own line stays; what the warning repeats stands once, below it.
    await expect(page.getByTestId('inscribe-raresat-content-0').locator('li')).toHaveText(['Rare sat from block 2016']);
    await row.screenshot({ path: `${SHOTS}/${width}-01-picker-row.png` });

    await row.getByTestId('inscribe-raresat-pick-0').click();
    const info = page.getByTestId('inscribe-landing-info-line');
    await expect(info).toHaveText([INFO]);
    await expect(page.locator('[data-testid^="inscribe-consent-check-"]')).toHaveCount(0);
    await expect(page.getByTestId('inscribe-blocked-reason')).toHaveCount(0);
    await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
    await expectInsideColumn(info);
    await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-02-reinscription-info.png` });
  });

  test(`an unindexed coin picked to pay an inscription asks first, beside "Choose another coin" (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/inscribe', { wallet: true, coins: 'unindexed' });
    await page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-an-unindexed-coin.txt'));
    await pickCoin(page, 'failed');

    const button = page.getByTestId('inscribe-btn');
    await expect(page.getByTestId('inscribe-consent-lead')).toHaveText(INSCRIBE_LEAD);
    await expect(page.getByTestId('inscribe-consent-statement')).toHaveText([UNCHECKED_STATEMENT]);
    const check = page.getByTestId('inscribe-consent-check-0');
    await expect(check).not.toBeChecked();
    await expect(page.getByTestId('funding-refusal-choose-coin')).toBeVisible();
    await expect(page.getByTestId('inscribe-blocked-reason')).toHaveCount(0);
    await expect(button).toBeDisabled();
    await expectInsideColumn(page.getByTestId('inscribe-consent-statement'));
    const action = page.locator('[data-form-section="action"]');
    await action.screenshot({ path: `${SHOTS}/${width}-03-inscribe-unchecked-unticked.png` });

    await check.check();
    await expect(page.getByTestId('funding-asset-notice')).toBeVisible();
    await expect(button).toBeEnabled();
    await action.screenshot({ path: `${SHOTS}/${width}-04-inscribe-unchecked-ticked.png` });
  });

  test(`an unindexed coin picked to pay a mint asks first, beside "Choose another coin" (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/cat21-mint', { wallet: true, coins: 'unindexed' });
    await pickCoin(page, 'failed');

    const button = page.getByTestId('mint-cat-button');
    await expect(page.getByTestId('mint-consent-lead')).toHaveText(MINT_LEAD);
    await expect(page.getByTestId('mint-consent-statement')).toHaveText([UNCHECKED_STATEMENT]);
    const check = page.getByTestId('mint-consent-check-0');
    await expect(check).not.toBeChecked();
    await expect(page.getByTestId('funding-refusal-choose-coin')).toBeVisible();
    await expect(page.getByTestId('mint-blocked-reason')).toHaveCount(0);
    await expect(page.getByTestId('utxo-error')).toHaveCount(0);
    await expect(button).toBeDisabled();
    await expectInsideColumn(page.getByTestId('mint-consent-statement'));
    const action = page.locator('[data-form-section="action"]');
    await action.screenshot({ path: `${SHOTS}/${width}-05-mint-unchecked-unticked.png` });

    await check.check();
    await expect(page.getByTestId('funding-asset-notice')).toBeVisible();
    await expect(button).toBeEnabled();
    await action.screenshot({ path: `${SHOTS}/${width}-06-mint-unchecked-ticked.png` });
  });

  test(`a cat coin the scan cannot place, picked to pay a mint, is refused outright, with "Choose another coin" (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/cat21-mint', { wallet: true, coins: 'cat' });
    await pickCoin(page, 'assets');

    const reason = page.getByTestId('mint-blocked-reason');
    await expect(reason).toHaveText(`${CAT_REFUSAL} Choose another coin`);
    await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(0);
    await expect(page.getByTestId('mint-cat-button')).toBeDisabled();
    await expectInsideColumn(reason);
    await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-07-mint-cat-refused.png` });

    await reason.getByTestId('funding-refusal-choose-coin').click();
    await page.locator('[data-testid="utxo-row"][data-bucket="clean"] [data-testid="utxo-row-pick"]').click();
    await expect(reason).toHaveCount(0);
    await expect(page.getByTestId('mint-cat-button')).toBeEnabled();
  });

  test(`a cat coin the scan cannot place, the only covering coin: no label, and its row carries the SDK's refusal (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/cat21-mint', { wallet: true, coins: 'cat-only' });
    const reason = page.getByTestId('mint-blocked-reason');
    await expect(reason).toHaveText(`${CAT_REFUSAL} Choose another coin`);
    // Nothing resolves, so there is no cost line to open: the refusal's own offer opens the list.
    await reason.getByTestId('funding-refusal-choose-coin').click();
    const list = page.getByTestId('coin-list');
    await expect(list).toBeVisible();
    const row = page.locator('[data-testid="utxo-row"][data-bucket="assets"]');
    const mark = row.getByTestId('utxo-landing-mark');
    await expect(mark).toHaveText(CAT_REFUSAL);
    await expect(mark).toHaveAttribute('data-kind', 'hard');
    await expect(row.locator('[data-testid^="utxo-recommended"], [data-testid^="utxo-best-fit"]')).toHaveCount(0);
    await expect(page.getByTestId('mint-cat-button')).toBeDisabled();
    await expectInsideColumn(mark);
    await list.screenshot({ path: `${SHOTS}/${width}-08-mint-cat-only-row-mark.png` });
  });

  for (const form of [
    { name: 'mint', path: '/cat21-mint', prefix: 'mint', button: 'mint-cat-button', paying: 'this mint', prepare: async (_page: Page) => undefined },
    { name: 'inscribe', path: '/inscribe', prefix: 'inscribe', button: 'inscribe-btn', paying: 'this inscription', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-a-coin-whose-last-sat-is-inscribed.txt')) },
  ]) {
    test(`an inscription the fee takes, ${form.name}: one box naming the id, the full one beside it, inside the column (${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await visit(page, form.path, { wallet: true, coins: 'inscribed-fee' });
      await form.prepare(page);
      await expect(page.getByTestId(`${form.prefix}-consent-lead`)).toHaveText(
        `The coin paying for ${form.paying} carries Inscription ${shortenIdentifier(INSCRIBED_COIN_INSCRIPTION)}, which leaves your wallet with this transaction. Confirm it below to use this coin.`,
      );
      const statement = page.getByTestId(`${form.prefix}-consent-statement`);
      const expected = keepNumbersOnOneLine(`I know that Inscription ${shortenIdentifier(INSCRIBED_COIN_INSCRIPTION)} goes to the miner as fee and is lost.`);
      await expect(statement).toHaveText([expected]);
      expect(await statement.evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))).toEqual([expected]);
      await expect(page.getByTestId(`${form.prefix}-consent-check-0`)).not.toBeChecked();
      await expect(page.getByTestId(form.button)).toBeDisabled();
      await expectInsideColumn(statement);
      const list = page.getByTestId(`${form.prefix}-consent-0`).getByTestId('asset-list');
      await list.locator('summary').click();
      await expect(list.getByRole('link')).toBeVisible();
      await expect(list.getByRole('link')).toHaveAttribute('title', INSCRIBED_COIN_INSCRIPTION);
      await expectInsideColumn(list);
      await expect(page.getByTestId(`${form.prefix}-consent-check-0`)).not.toBeChecked();
      await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-09-${form.name}-inscription-to-fee.png` });
    });
  }
}
