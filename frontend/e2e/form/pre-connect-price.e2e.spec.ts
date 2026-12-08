import { test, expect, Page, Locator } from '@playwright/test';
import { estimateMintBeforeConnect, Network } from 'ordpool-sdk';
import { visit } from './form-harness';

/**
 * A visitor sees the price before connecting a wallet. Without a wallet the
 * cost line is an estimate, labelled as one, computed by the SDK at the
 * chosen fee rate; the coin list, the funding notices and the "Paid from"
 * row need a wallet's coins and stay hidden. Once a wallet is connected the
 * line is the price of the coin the page will spend, without the label.
 */

interface PriceForm {
  name: string;
  path: string;
  cost: string;
  fee: string;
  prepare: (page: Page) => Promise<void>;
  /** The SDK's pre-connect total at a rate, on mainnet as the e2e build runs. */
  estimate: (rate: number) => number;
}

const FORMS: PriceForm[] = [
  { name: 'CAT-21 mint', path: '/cat21-mint', cost: 'mint-total-cost', fee: 'cat21-fee-rate', prepare: async () => undefined,
    estimate: (rate) => estimateMintBeforeConnect({ feeRatePerVbyte: rate, network: Network.Mainnet }).totalSats },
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

for (const form of FORMS) {
  test.describe(`${form.name}: the price before a wallet connects`, () => {
    test('shows an estimate, labelled as one, that follows the fee rate', async ({ page }) => {
      await visit(page, form.path, { wallet: false });
      await form.prepare(page);
      await expect(page.getByTestId('connect-wallet-trigger')).toBeVisible();

      const cost = page.getByTestId(form.cost);
      await expect(cost).toBeVisible();
      await expect(page.getByTestId('cost-estimate')).toHaveText(/^Estimate\b/);

      await setFeeRate(page, form.fee, '2');
      await expect.poll(() => satsIn(cost)).toBe(form.estimate(2));
      const atTwo = await satsIn(cost);
      await setFeeRate(page, form.fee, '20');
      await expect.poll(() => satsIn(cost)).toBeGreaterThan(atTwo);
    });

    test('keeps the coin list, the notices and "Paid from" behind the connect', async ({ page }) => {
      await visit(page, form.path, { wallet: false });
      await form.prepare(page);
      await expect(page.getByTestId(form.cost)).toBeVisible();
      for (const id of ['paid-from', 'coin-list-toggle', 'funding-asset-notice', 'fund-payment-address']) {
        await expect(page.getByTestId(id), `${id} needs a wallet`).toHaveCount(0);
      }
    });

    test('with a wallet the line is the price of the coin it spends, no estimate label', async ({ page }) => {
      await visit(page, form.path, { wallet: true });
      await form.prepare(page);
      const cost = page.getByTestId(form.cost);
      await expect(cost).toBeVisible();
      await expect(page.getByTestId('paid-from')).toHaveCount(1);
      await expect(page.getByTestId('cost-estimate')).toHaveCount(0);
    });
  });
}
