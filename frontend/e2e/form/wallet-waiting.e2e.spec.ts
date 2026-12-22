import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { REQUEST_LEFT_OPEN } from 'ordpool-sdk';
import { disconnect, LEATHER, ONE_ADDRESS, textFile, visit } from './form-harness';

/**
 * Real:   both forms on `ng serve -c ordpool-e2e`, the SDK's orchestrators, its Leather signer and its waiting notice
 * Faked:  the network answers (form-harness), the page's clock, and a Leather that takes a signature request and never answers
 * Proves: from the click on nothing in the form can be changed and the page says where to cancel; after 60 seconds the
 *         form that signs says how to go on, no sooner; a form that signs nothing never says it; a wallet that is
 *         disconnected while it is asked leaves a way out, and what it signs afterwards is not sent; and once the
 *         wallet has signed, the page no longer says that it could be cancelled there; a late signature for an
 *         abandoned request changes nothing about the attempt that follows it; and while a request is open the button
 *         stays off, whichever wallet is connected
 */
const SHOTS = path.resolve(__dirname, '../../test-results/wallet-waiting');
const NOTICE = 'Still waiting for Leather. If no Leather window is open, reload this page and start again. Nothing has been sent.';

const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', success: 'mint-success', other: { href: '/inscribe', button: 'inscribe-btn' }, prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', success: 'inscribe-success', other: { href: '/cat21-mint', button: 'mint-cat-button' }, prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('waiting.txt')) },
];

/** Open the form with a wallet that never answers, and send it the signature request. */
async function askTheSilentWallet(page: Page, form: typeof FORMS[number]): Promise<void> {
  await page.clock.install();
  await page.addInitScript(() => {
    const w = window as unknown as { asked: string[]; LeatherProvider: unknown };
    w.asked = [];
    w.LeatherProvider = { request: (method: string) => { w.asked.push(method); return new Promise(() => undefined); } };
  });
  await visit(page, form.path, { wallet: true, coins: 'clean' });
  await form.prepare(page);
  await expect(page.getByTestId(form.button)).toBeEnabled();
  await page.getByTestId(form.button).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(['signPsbt']);
}

for (const width of [1280, 390]) {
  for (const form of FORMS) {
    test(`${form.name}: a wallet silent for 60 seconds gets a sentence above the button (${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await askTheSilentWallet(page, form);
      // Every control is locked, the button too; the page says who can cancel.
      const controls = page.locator('fieldset.mint-lock').locator('input, button, select, textarea');
      expect(await controls.count()).toBeGreaterThan(5);
      expect(await controls.evaluateAll((all) => all.filter((e) => !e.matches(':disabled')).map((e) => e.outerHTML.slice(0, 120)))).toEqual([]);
      await expect(page.getByTestId('wallet-asked')).toHaveText('Waiting for your wallet. To cancel, reject the request in your wallet.');
      const notice = page.getByTestId('wallet-waiting');
      await page.clock.fastForward(50_000);
      await expect(page.getByTestId(form.button)).toBeDisabled();
      await expect(notice).toHaveCount(0);
      await page.clock.fastForward(10_000);
      await expect(notice).toHaveText(NOTICE);
      const box = await notice.evaluate((e) => ({ right: e.getBoundingClientRect().right, column: (e.closest('[data-form-section]') as HTMLElement).getBoundingClientRect().right }));
      expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.column);
      await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-${form.name}.png` });
    });
  }
}

for (const form of FORMS) {
  test(`${form.name}: a rejection in the wallet opens the form again`, async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { reject: () => void; LeatherProvider: unknown };
      w.LeatherProvider = { request: () => new Promise((_resolve, reject) => { w.reject = () => reject({ error: { code: 4001, message: 'User rejected request' } }); }) };
    });
    await visit(page, form.path, { wallet: true, coins: 'clean' });
    await form.prepare(page);
    await page.getByTestId(form.button).click();
    await expect(page.getByTestId('wallet-asked')).toBeVisible();
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { reject?: () => void }).reject)).toBe('function');
    await page.evaluate(() => (window as unknown as { reject: () => void }).reject());
    await expect(page.getByTestId('wallet-asked')).toHaveCount(0);
    await expect(page.getByTestId(form.button)).toBeEnabled();
    await expect(page.locator('fieldset.mint-lock:disabled')).toHaveCount(0);
  });

  test(`${form.name}: the request left open here says nothing on the other form`, async ({ page }) => {
    await askTheSilentWallet(page, form);
    await page.locator(`a[href="${form.other.href}"]`).first().dispatchEvent('click');
    await expect(page.getByTestId(form.other.button)).toBeVisible();
    // Still the same document: the open request came along.
    expect(await page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(['signPsbt']);
    await page.clock.fastForward(61_000);
    await expect(page.getByTestId(form.other.button)).toBeVisible();
    await expect(page.getByTestId('wallet-waiting')).toHaveCount(0);
  });
}

for (const mode of ['single', 'batch'] as const) {
  test(`inscribe: a file dropped while the wallet is asked changes nothing (${mode})`, async ({ page }) => {
    const single = FORMS[1];
    await askTheSilentWallet(page, mode === 'single' ? single : {
      ...single,
      prepare: async (p: Page) => {
        await p.getByTestId('inscribe-mode-batch').click();
        await p.getByTestId('inscribe-batch-input').setInputFiles([textFile('waiting.txt')]);
      },
    });
    const zone = page.locator('.dropzone').first();
    const drop = () => zone.evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(['another file'], 'dropped.txt', { type: 'text/plain' }));
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await drop();
    await page.clock.runFor(1_000);
    await expect(page.locator('main')).toContainText('waiting.txt');
    await expect(page.locator('main')).not.toContainText('dropped.txt');
  });
}

/** A Leather that signs when the test lets it, and a node that answers when the test lets it. */
async function askTheSlowWallet(page: Page, form: typeof FORMS[number]): Promise<{ sent: string[]; sign: (request?: number) => Promise<void>; answer: () => void; asked: (times: number) => Promise<void> }> {
  const sent: string[] = [];
  let answer = (): void => undefined;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  await page.exposeFunction('signWithPaymentKey', (psbtHex: string) => {
    const tx = btc.Transaction.fromPSBT(hex.decode(psbtHex));
    tx.signIdx(new Uint8Array(32).fill(0x11), 0);
    return hex.encode(tx.toPSBT());
  });
  await page.addInitScript((addresses) => {
    const w = window as unknown as { requests: Array<() => Promise<void>>; signWithPaymentKey: (h: string) => Promise<string>; LeatherProvider: unknown };
    w.requests = [];
    w.LeatherProvider = { request: (method: string, params: { hex: string }) => (method === 'getAddresses' ? Promise.resolve({ result: { addresses } }) : new Promise((resolve) => {
      w.requests.push(async () => resolve({ result: { hex: await w.signWithPaymentKey(params.hex) } }));
    })) };
  }, [
    { symbol: 'BTC', type: 'p2wpkh', address: LEATHER.paymentAddress, publicKey: LEATHER.paymentPublicKey },
    { symbol: 'BTC', type: 'p2tr', address: LEATHER.ordinalsAddress, publicKey: LEATHER.ordinalsPublicKey },
  ]);
  const id = (raw: string) => btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }).id;
  await page.route(/\/api\/txs\/test$/, async (r) => {
    const all = r.request().postDataJSON() as string[];
    await answered;
    await r.fulfill({ json: all.map((h) => ({ txid: id(h), allowed: true })) });
  });
  await page.route(/\/api\/txs\/package$/, (r) => {
    const ids = (r.request().postDataJSON() as string[]).map(id);
    sent.push('pair');
    return r.fulfill({ json: { package_msg: 'success', 'tx-results': Object.fromEntries(ids.map((txid) => [txid, { txid }])) } });
  });
  await page.route(/\/api\/tx$/, async (r) => {
    sent.push('mint');
    await answered;
    await r.fulfill({ body: id(r.request().postData() ?? '') });
  });
  await visit(page, form.path, { wallet: true, coins: 'clean' });
  await form.prepare(page);
  await page.getByTestId(form.button).click();
  const asked = (times: number) => expect.poll(() => page.evaluate(() => (window as unknown as { requests: unknown[] }).requests.length)).toBe(times);
  await asked(1);
  return { sent, answer, asked, sign: (request = 0) => page.evaluate((i) => (window as unknown as { requests: Array<() => Promise<void>> }).requests[i](), request) };
}

for (const form of FORMS) {
  test(`${form.name}: once the wallet has signed, the page says that it is sending`, async ({ page }) => {
    const wallet = await askTheSlowWallet(page, form);
    const told = page.getByTestId('wallet-asked');
    const button = page.getByTestId(form.button);
    await expect(told).toHaveText('Waiting for your wallet. To cancel, reject the request in your wallet.');
    await expect(button).toHaveText('Confirm in your wallet…');
    await wallet.sign();
    await expect(told).toHaveText('Signed. Sending now, please wait.');
    await expect(button).toHaveText('Sending…');
    await expect(button).toBeDisabled();
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-${form.name}-sending.png` });
    }
    wallet.answer();
    await expect(page.getByTestId(form.success)).toBeVisible();
    await expect(told).toHaveCount(0);
  });

  test(`${form.name}: a wallet disconnected while it is asked leaves a way out, and its late signature is not sent`, async ({ page }) => {
    const wallet = await askTheSlowWallet(page, form);
    await disconnect(page);
    const left = page.getByTestId('request-left-open');
    await expect(left.locator('p').first()).toHaveText(REQUEST_LEFT_OPEN.disconnected);
    await expect(page.getByTestId('wallet-asked')).toHaveCount(0);
    await expect(page.getByTestId('connect-wallet-trigger')).toBeEnabled();
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-${form.name}-left-open.png` });
    }
    await page.getByTestId('stop-waiting').click();
    await expect(left).toHaveCount(0);
    await expect(page.locator('fieldset.mint-lock:disabled')).toHaveCount(0);
    // A late signature may still be checked by the node, which sends nothing.
    wallet.answer();
    await wallet.sign();
    await page.waitForTimeout(1_000);
    expect(wallet.sent).toEqual([]);
  });

  test(`${form.name}: the button stays off while the request is open, also when a wallet is connected again`, async ({ page }) => {
    await page.addInitScript(({ address, key }) => {
      const answer = <T>(value: T) => () => Promise.resolve(value);
      (window as unknown as { unisat: unknown }).unisat = { requestAccounts: answer([address]), getAccounts: answer([address]), getPublicKey: answer(key), on: () => undefined, removeListener: () => undefined };
    }, { address: ONE_ADDRESS.paymentAddress, key: ONE_ADDRESS.paymentPublicKey });
    const wallet = await askTheSlowWallet(page, form);
    const button = page.getByTestId(form.button);
    const connect = async (type: string) => {
      await page.getByTestId('connect-wallet-trigger').click();
      await page.getByTestId(`wallet-connect-${type}`).click();
      await expect(page.getByTestId('wallet-picker-list')).toHaveCount(0);
      await expect(button).toHaveText('Confirm in your wallet…');
      await expect(button).toBeDisabled();
    };
    await disconnect(page);
    await connect('unisat');
    const left = page.getByTestId('request-left-open');
    await expect(left.locator('p').first()).toHaveText(REQUEST_LEFT_OPEN.otherWallet);
    await expect(page.getByTestId('stop-waiting')).toBeEnabled();
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('[data-form-section="action"]').screenshot({ path: `${SHOTS}/${width}-${form.name}-other-wallet.png` });
    }
    await disconnect(page);
    // The wallet that was asked is back, and its open request counts again.
    await connect('leather');
    await expect(left).toHaveCount(0);
    await expect(page.getByTestId('wallet-asked')).toHaveText('Waiting for your wallet. To cancel, reject the request in your wallet.');
    await wallet.asked(1);
    wallet.answer();
    await wallet.sign();
    await expect(page.getByTestId(form.success)).toBeVisible();
    expect(wallet.sent).toEqual([form.name === 'inscribe' ? 'pair' : 'mint']);
  });

  test(`${form.name}: a late signature for an abandoned request says nothing about the new attempt`, async ({ page }) => {
    const wallet = await askTheSlowWallet(page, form);
    const told = page.getByTestId('wallet-asked');
    const button = page.getByTestId(form.button);
    await disconnect(page);
    await page.getByTestId('stop-waiting').click();
    await page.getByTestId('connect-wallet-trigger').click();
    await page.getByTestId('wallet-connect-leather').click();
    await expect(button).toBeEnabled();
    await button.click();
    await wallet.asked(2);
    await expect(told).toHaveText('Waiting for your wallet. To cancel, reject the request in your wallet.');
    // The abandoned request is signed now. An inscribe has its pair checked by the node, which is as far as it gets.
    const checked = form.name === 'inscribe' ? page.waitForRequest(/\/api\/txs\/test$/) : null;
    await wallet.sign(0);
    await checked;
    await page.waitForTimeout(1_000);
    await expect(told).toHaveText('Waiting for your wallet. To cancel, reject the request in your wallet.');
    await expect(button).toHaveText('Confirm in your wallet…');
    expect(wallet.sent).toEqual([]);
    await wallet.sign(1);
    await expect(told).toHaveText('Signed. Sending now, please wait.');
    wallet.answer();
    await expect(page.getByTestId(form.success)).toBeVisible();
    expect(wallet.sent).toEqual([form.name === 'inscribe' ? 'pair' : 'mint']);
  });
}
