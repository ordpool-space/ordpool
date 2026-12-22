import { test, expect, Locator, Page } from '@playwright/test';
import * as path from 'node:path';
import { MANY_STAYING, MANY_TO_FEE, SOMEONE_ELSE, textFile, visit } from './form-harness';

/**
 * A sentence that counts assets has the list of exactly those assets beside
 * it, on the phone and on the desktop, each state saved as a screenshot.
 *
 * The `many` coin carries 12 inscriptions on the sat the new output lands on
 * and 11 on the sat the fee takes. Sent to the wallet's own address, the 12 stay
 * (an info line) and the 11 are lost (a statement with a checkbox). In a batch
 * whose file goes to someone else, both leave, to two destinations: two
 * statements, each with its own list.
 */
const SHOTS = path.resolve(__dirname, '../../test-results/asset-lists');
const ordpoolLink = (id: string): string => `https://ordpool.space/tx/${id.split('i')[0]}?artifact=${id}`;
const hrefs = (list: Locator): Promise<(string | null)[]> => list.locator('li a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));

/** Nothing in the action section runs past its column, and the page never scrolls sideways. */
async function expectFits(page: Page, el: Locator): Promise<void> {
  const box = await el.evaluate((e) => ({ right: e.getBoundingClientRect().right, column: (e.closest('[data-form-section]') as HTMLElement).getBoundingClientRect().right, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
  expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
  expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
}

/** A coin with this many assets is never spent unasked: the person picks it, from the notice's own offer. */
async function pickTheCoin(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Choose a coin' }).click();
  await page.locator('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]').click();
}

const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('paid-by-a-coin-with-many-inscriptions.txt')) },
];

for (const width of [1280, 390]) {
  for (const form of FORMS) {
    test(`${form.name}: 12 inscriptions stay, 11 go to the fee, each sentence opens its own list (${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await visit(page, form.path, { wallet: true, coins: 'many-only' });
      await form.prepare(page);
      await expect(page.getByTestId(form.button)).toBeDisabled();
      await pickTheCoin(page);

      const box = page.getByTestId(`${form.name}-consent-0`);
      await expect(box).toBeVisible();
      const check = page.getByTestId(`${form.name}-consent-check-0`);
      const button = page.getByTestId(form.button);
      const statement = box.getByTestId(`${form.name}-consent-statement`);
      await expect(statement).toHaveText(['I know that 11 inscriptions on this coin go to the miner as fee and are lost.']);
      const action = page.locator('[data-form-section="action"]');
      await action.screenshot({ path: `${SHOTS}/${width}-${form.name}-1-closed.png` });

      // The lead above the box and the statement beside it each open their own list.
      const lead = action.locator('.asset-consent-lead').getByTestId('asset-list');
      const leaving = box.getByTestId('asset-list');
      for (const list of [lead, leaving]) {
        await expect(list.locator('summary')).toHaveText(['11 inscriptions']);
        expect(await hrefs(list)).toEqual(MANY_TO_FEE.map(ordpoolLink));
        await list.locator('summary').click();
        await expect(list.locator('li').first()).toBeVisible();
        await expectFits(page, list);
      }
      // Reading a list confirms nothing.
      await expect(check).not.toBeChecked();
      await expect(button).toBeDisabled();
      await action.screenshot({ path: `${SHOTS}/${width}-${form.name}-2-open.png` });

      // The statement is the box's label. Once confirmed, the SDK also tells what stays.
      await statement.click();
      await expect(check).toBeChecked();
      await expect(button).toBeEnabled();
      const staying = page.getByTestId(`${form.name}-landing-info`).getByTestId('asset-list');
      await expect(staying.locator('summary')).toHaveText(['12 inscriptions']);
      expect(await hrefs(staying)).toEqual(MANY_STAYING.map(ordpoolLink));
      await staying.locator('summary').click();
      await expect(staying.locator('li').first()).toBeVisible();
      await expectFits(page, staying);
      expect(await hrefs(leaving)).toEqual(MANY_TO_FEE.map(ordpoolLink));
      await expect(check).toBeChecked();
      await action.screenshot({ path: `${SHOTS}/${width}-${form.name}-3-ticked.png` });
    });
  }

  test(`batch to someone else: 12 inscriptions go to the recipient, 11 to the fee, two statements with two lists (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/inscribe', { wallet: true, coins: 'many-only' });
    await page.getByTestId('inscribe-mode-batch').click();
    await page.getByTestId('inscribe-batch-input').setInputFiles([textFile('for-someone-else.txt')]);
    await page.getByText('Options for this inscription').click();
    await page.getByTestId('inscribe-batch-destination-0').fill(SOMEONE_ELSE);
    await pickTheCoin(page);

    const box = page.getByTestId('inscribe-consent-0');
    const statements = box.getByTestId('inscribe-consent-statement');
    await expect(statements).toHaveText([
      `I know that this is a reinscription: the new inscription goes onto a sat that already carries 12 inscriptions, and all go to the recipient (${SOMEONE_ELSE}).`,
      'I know that 11 inscriptions on this coin go to the miner as fee and are lost.',
    ]);
    const lists = box.getByTestId('asset-list');
    await expect(lists.locator('summary')).toHaveText(['12 inscriptions', '11 inscriptions']);
    // Each list stands directly behind the statement it belongs to.
    for (const [i, ids] of [MANY_STAYING, MANY_TO_FEE].entries()) {
      const own = statements.nth(i).locator('xpath=following-sibling::*[1]').getByTestId('asset-list');
      expect(await hrefs(own)).toEqual(ids.map(ordpoolLink));
      await own.locator('summary').click();
      await expect(own.locator('li').first()).toBeVisible();
      await expectFits(page, own);
      await expectFits(page, statements.nth(i));
    }
    // An open list ends clear of the next statement.
    const gap = await statements.nth(1).evaluate((next, list) => next.getBoundingClientRect().top - (list as Element).getBoundingClientRect().bottom, await lists.first().elementHandle());
    expect(gap).toBeGreaterThanOrEqual(8);
    const check = page.getByTestId('inscribe-consent-check-0');
    const button = page.getByTestId('inscribe-btn');
    await expect(check).not.toBeChecked();
    await expect(button).toBeDisabled();
    const action = page.locator('[data-form-section="action"]');
    await action.screenshot({ path: `${SHOTS}/${width}-batch-6-two-destinations.png` });
    await statements.nth(1).click();
    await expect(check).toBeChecked();
    await expect(button).toBeEnabled();
  });

  test(`a coin with more rare sats than the list holds says so (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/cat21-mint', { wallet: true, coins: 'many-rare' });
    await pickTheCoin(page);
    const lists = page.locator('[data-form-section="action"]').getByTestId('asset-list');
    await expect(lists.first()).toBeVisible();
    for (const list of await lists.all()) {
      await list.locator('summary').click();
      await expect(list.getByTestId('asset-list-more')).toHaveText('This coin carries more rare sats than listed here.');
      await expect(list.locator('li')).toHaveCount(1_000);
      await expectFits(page, list);
    }
    await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-mint-4-more-rare-sats.png` });
  });

  test(`opening the list on a coin card reads it and does not pick the coin (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await visit(page, '/cat21-mint', { wallet: true, coins: 'many' });
    await page.locator('details[data-testid$="cost-details"] > summary').click();
    await page.getByTestId('coin-list-toggle').click();
    const row = page.locator('[data-testid="utxo-row"][data-bucket="assets"]');
    const pick = row.getByTestId('utxo-row-pick');
    await expect(pick).not.toBeChecked();
    const list = row.getByTestId('asset-list').first();
    await list.locator('summary').click();
    await expect(list.locator('li')).toHaveCount(MANY_STAYING.length + MANY_TO_FEE.length);
    await expect(list.locator('li').first()).toBeVisible();
    await expect(pick).not.toBeChecked();
    await expectFits(page, list);
    await page.getByTestId('coin-list').screenshot({ path: `${SHOTS}/${width}-mint-5-coin-card-open.png` });
  });
}
