import { test, expect, Page, Locator } from '@playwright/test';
import { COST_LINE_LABELS, estimateMintBeforeConnect, Network } from 'ordpool-sdk';
import { visit, textFile } from './form-harness';

/**
 * A visitor sees the price before connecting a wallet. Without a wallet the
 * cost line is the SDK's estimate at the chosen fee rate, led and labelled
 * with the SDK's words (`COST_LINE_LABELS.payEstimate`, `.estimateNote`); the
 * coin list, the funding notices and the "Paid from" row need a wallet's coins
 * and stay hidden. Once a wallet is connected the line is the price of the
 * coin the page will spend, without the label.
 *
 * The harness's connected wallet pays from a native segwit address to a
 * taproot one with a 40 000 sat coin that leaves change, which is the wallet
 * the SDK estimates for, so there the estimate and the exact price agree.
 */

interface PriceForm {
  name: string;
  path: string;
  cost: string;
  fee: string;
  prepare: (page: Page) => Promise<void>;
}

const FORMS: PriceForm[] = [
  { name: 'CAT-21 mint', path: '/cat21-mint', cost: 'mint-total-cost', fee: 'cat21-fee-rate', prepare: async () => undefined },
  {
    name: 'inscribe, single file', path: '/inscribe', cost: 'inscribe-total-cost', fee: 'inscribe-fee-rate',
    prepare: async (page) => { await page.getByTestId('inscribe-file-input').setInputFiles(textFile('one.txt')); },
  },
];

/** The sat amount in the cost line's price, as a number. */
async function satsIn(cost: Locator): Promise<number> {
  const text = (await cost.getByTestId('cost-price').locator('strong').innerText()).replace(/[^\d]/g, '');
  return Number(text);
}

async function setFeeRate(page: Page, testId: string, rate: string): Promise<void> {
  const input = page.getByTestId(testId);
  await input.fill(rate);
  await input.blur();
}

/** The cost line's price at `rate`, once two reads in a row agree on a number. */
async function priceAt(page: Page, form: PriceForm, rate: string): Promise<number> {
  const cost = page.getByTestId(form.cost);
  await setFeeRate(page, form.fee, rate);
  let last = -1;
  await expect.poll(async () => {
    const now = await satsIn(cost).catch(() => 0);
    const settled = now > 0 && now === last;
    last = now;
    return settled;
  }, { intervals: [250] }).toBe(true);
  return last;
}

for (const form of FORMS) {
  test.describe(`${form.name}: the price before a wallet connects`, () => {
    test('shows an estimate in the SDK\'s words that follows the fee rate', async ({ page }) => {
      await visit(page, form.path, { wallet: false });
      await form.prepare(page);
      await expect(page.getByTestId('connect-wallet-trigger')).toBeVisible();

      const cost = page.getByTestId(form.cost);
      await expect(cost).toBeVisible();
      await expect(cost.getByTestId('cost-price')).toContainText(COST_LINE_LABELS.payEstimate);
      await expect(page.getByTestId('cost-estimate')).toHaveText(COST_LINE_LABELS.estimateNote);

      const atTwo = await priceAt(page, form, '2');
      expect(await priceAt(page, form, '20')).toBeGreaterThan(atTwo);
    });

    test('keeps the coin list, the notices and "Paid from" behind the connect', async ({ page }) => {
      await visit(page, form.path, { wallet: false });
      await form.prepare(page);
      await expect(page.getByTestId(form.cost)).toBeVisible();
      for (const id of ['paid-from', 'coin-list-toggle', 'funding-asset-notice', 'fund-payment-address']) {
        await expect(page.getByTestId(id), `${id} needs a wallet`).toHaveCount(0);
      }
    });

    test('the estimate is the exact price for the wallet it assumes', async ({ page, context }) => {
      await visit(page, form.path, { wallet: false });
      await form.prepare(page);
      const estimate = await priceAt(page, form, '2');

      const connected = await context.newPage();
      await visit(connected, form.path, { wallet: true });
      await form.prepare(connected);
      await expect(connected.getByTestId('paid-from')).toHaveCount(1);
      await expect(connected.getByTestId('cost-estimate')).toHaveCount(0);
      await expect(connected.getByTestId(form.cost).getByTestId('cost-price')).not.toContainText(COST_LINE_LABELS.payEstimate);
      expect(await priceAt(connected, form, '2')).toBe(estimate);
    });
  });
}

test('CAT-21 mint: the estimate is the SDK\'s total', async ({ page }) => {
  await visit(page, '/cat21-mint', { wallet: false });
  await setFeeRate(page, 'cat21-fee-rate', '2');
  await expect.poll(() => satsIn(page.getByTestId('mint-total-cost')))
    .toBe(estimateMintBeforeConnect({ feeRatePerVbyte: 2, network: Network.Mainnet }).totalSats);
});
