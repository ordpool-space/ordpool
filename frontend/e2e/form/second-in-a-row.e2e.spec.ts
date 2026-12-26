import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { electrsConfirmedUtxoFixture, notIndexedOutputFixture } from 'ordpool-sdk/testing';
import { LEATHER, textFile, visit } from './form-harness';

/**
 * Real:   /cat21-mint and /inscribe on `ng serve -c ordpool-e2e`, the SDK's orchestrators and its Leather signer; the transactions are really signed
 * Faked:  the network answers (form-harness), and a node that takes every transaction while the index does not know it yet
 * Proves: after a sent transaction the same page asks to wait for the block instead of offering the spent coin, or the change no block holds yet, for a second one; the change picked by hand ends the wait
 */
const SHOTS = path.resolve(__dirname, '../../test-results/second-in-a-row');
/** The private key behind the harness wallet's payment address. */
const PAYMENT_KEY = new Uint8Array(32).fill(0x11);
const WAIT = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';

const read = (raw: string): btc.Transaction =>
  btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });

/** A Leather that signs, and a node that takes what it is sent; `sent` holds the transactions in order. */
async function takingNode(page: Page): Promise<btc.Transaction[]> {
  const sent: btc.Transaction[] = [];
  await page.exposeFunction('signWithPaymentKey', (psbtHex: string) => {
    const tx = btc.Transaction.fromPSBT(hex.decode(psbtHex));
    tx.signIdx(PAYMENT_KEY, 0);
    return hex.encode(tx.toPSBT());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { signWithPaymentKey: (h: string) => Promise<string>; LeatherProvider: unknown };
    w.LeatherProvider = { request: async (_method: string, params: { hex: string }) => ({ result: { hex: await w.signWithPaymentKey(params.hex) } }) };
  });
  await page.route(/\/api\/tx$/, (r) => {
    const tx = read(r.request().postData() ?? '');
    sent.push(tx);
    return r.fulfill({ body: tx.id });
  });
  await page.route(/\/api\/txs\/test$/, (r) => r.fulfill({ json: (r.request().postDataJSON() as string[]).map((h) => ({ txid: read(h).id, allowed: true })) }));
  await page.route(/\/api\/txs\/package$/, (r) => {
    const pair = (r.request().postDataJSON() as string[]).map(read);
    sent.push(...pair);
    return r.fulfill({ json: { package_msg: 'success', 'tx-results': Object.fromEntries(pair.map(({ id }) => [id, { txid: id }])) } });
  });
  await page.route(/\/api\/tx\/[0-9a-f]{64}$/, (r) => r.fulfill({ json: { txid: r.request().url().slice(-64), status: { confirmed: false } } }));
  await page.route(/\/api\/tx\/[0-9a-f]{64}\/status$/, (r) => r.fulfill({ json: { confirmed: false } }));
  return sent;
}

for (const width of [1280, 390]) {
  for (const form of [
    { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', done: 'mint-success' },
    { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', done: 'inscribe-success' },
  ]) {
    for (const listed of ['the spent coin', 'the change'] as const) {
      test(`${form.name}: a second one waits for the block while the index lists ${listed} (${width})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        const sent = await takingNode(page);
        await visit(page, form.path, { wallet: true, coins: 'clean' });
        const chooseFile = async () => { if (form.name === 'inscribe') { await page.getByTestId('inscribe-file-input').setInputFiles(textFile('again.txt')); } };
        await chooseFile();
        await expect(page.getByTestId(form.button)).toBeEnabled();
        await page.getByTestId(form.button).click();
        await expect(page.getByTestId(form.done)).toBeVisible();

        if (listed === 'the change') {
          const [tx] = sent;
          const vout = tx.outputsLength - 1;
          const change = { ...electrsConfirmedUtxoFixture({ txid: tx.id, vout, value: Number(tx.getOutput(vout).amount) }), status: { confirmed: false } };
          await page.route(/\/api\/address\/[^/]+\/utxo$/, (r) => r.fulfill({ json: [change] }));
          await page.route(new RegExp(`^https://ord\\.(ordpool|cat21)\\.space/output/${tx.id}`), (r) => {
            const fx = notIndexedOutputFixture();
            return r.fulfill({ json: { ...(r.request().url().includes('ord.cat21.space') ? fx.cat21Ord : fx.ord), address: LEATHER.paymentAddress } });
          });
        }
        await page.getByTestId(form.done).getByRole('button', { name: /^(Mint another cat|Inscribe another file)$/ }).click();
        await chooseFile();

        const message = page.getByTestId('funding-insufficient-message');
        await expect(message).toHaveText(WAIT);
        await expect(page.getByTestId(form.button)).toBeDisabled();
        await expect(page.getByTestId('funding-insufficient-copy')).toHaveCount(0);
        await expect(page.getByTestId('funding-warning')).toHaveCount(0);
        const box = await message.evaluate((e) => ({ right: e.getBoundingClientRect().right, column: (e.closest('[data-form-section]') as HTMLElement).getBoundingClientRect().right, page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
        expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
        expect(box.page, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport);
        expect(sent).toHaveLength(form.name === 'mint' ? 1 : 2);
        await page.screenshot({ path: `${SHOTS}/${width}-${form.name}-${listed === 'the change' ? 'change' : 'spent'}.png`, fullPage: true });

        if (listed === 'the change') {
          // Picking the change by hand is the person's own decision: nothing is waited for any more.
          await page.getByTestId('coin-list-toggle').click();
          await page.getByTestId('utxo-row-pick').click();
          await expect(message).toHaveCount(0);
          // ord cannot read the change yet, so the form asks about its contents instead.
          await expect(page.getByText('I know that the contents of this coin could not be checked')).toBeVisible();
          await expect(page.getByTestId(form.button)).toBeDisabled();
          await page.screenshot({ path: `${SHOTS}/${width}-${form.name}-change-picked.png`, fullPage: true });
        }
      });
    }
  }
}
