import { expect, test } from '@playwright/test';
import { cleanOutputFixture, electrsConfirmedUtxoFixture } from 'ordpool-sdk/testing';
import { visit } from './form-harness';

/**
 * Connecting by public key: the balance of the chosen funding address stands
 * below the field with its dollar value, whole at phone width, where the
 * closed field cuts its own line off. The note about the automatic pick stands
 * only while that pick is chosen.
 */

/** The account key of BIP 84's published test vector, and its first two receive addresses. */
const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const FUNDED: Record<string, { txid: string; value: number }> = {
  bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu: { txid: 'a1'.repeat(32), value: 40_000 },
  bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g: { txid: 'b2'.repeat(32), value: 1_000_000 },
};

for (const width of [360, 390, 1280]) {
  test(`the chosen funding address shows its balance whole below the field (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await visit(page, '/cat21-mint', { wallet: false });
    await page.route(/\/api\/address\/[^/]+\/utxo$/, (r) => {
      const coin = FUNDED[new URL(r.request().url()).pathname.split('/').at(-2) ?? ''];
      return r.fulfill({ json: coin ? [electrsConfirmedUtxoFixture({ ...coin, vout: 0 })] : [] });
    });
    await page.route(/^https:\/\/ord\.(ordpool|cat21)\.space\/output\//, (r) => {
      const url = r.request().url();
      const [address, { value }] = Object.entries(FUNDED).find(([, coin]) => url.includes(coin.txid)) ?? ['', { value: 0 }];
      const { ord, cat21Ord } = cleanOutputFixture();
      // Well before a block's first sat, which is a rare one.
      const start = ord.sat_ranges[0][0] - 2_000_000;
      return r.fulfill({ json: { ...(url.includes('ord.cat21.space') ? cat21Ord : ord), value, address, sat_ranges: [[start, start + value]] } });
    });
    // cat21-ord's answer for an address it has never seen (GET https://ord.cat21.space/address/<address>, captured 2026-12-30).
    await page.route(/^https:\/\/ord\.cat21\.space\/address\//, (r) => r.fulfill({ json: { outputs: [], cats: [], cat_numbers: [], sat_balance: 0, runes_balances: [] } }));

    await page.getByTestId('connect-wallet-trigger').filter({ visible: true }).first().click();
    await page.getByTestId('wallet-connect-xpub').click();
    await page.getByTestId('xpub-connect-input').fill(ZPUB);
    await page.getByTestId('xpub-connect-scan').click();

    const field = page.getByLabel('Funding address (pays the mint)');
    const balance = page.getByTestId('xpub-funding-balance');
    const note = page.getByTestId('xpub-auto-picked');
    const isWhole = () => balance.evaluate((el) => {
      const dialog = (el.closest('.modal-content') as HTMLElement).getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && text.left >= dialog.left && text.right <= dialog.right;
    });
    await expect(balance).toHaveText('0.01000000\u00a0BTC ($900.00)');
    expect(await isWhole()).toBe(true);
    await expect(note).toHaveText('Auto-picked: the highest-funded address.');

    await field.selectOption({ index: 0 });
    await expect(balance).toHaveText('40\u00a0000\u00a0sats ($36.00)');
    expect(await isWhole()).toBe(true);
    // The scan picked the other address: its note goes with the choice and comes back with it.
    await expect(note).toHaveCount(0);
    await field.selectOption({ index: 1 });
    await expect(note).toHaveText('Auto-picked: the highest-funded address.');
  });
}
