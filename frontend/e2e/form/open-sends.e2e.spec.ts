import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { AMOUNT_BACK_SENT, FEE_RAISED_KEEP_PAGE, GET_AMOUNT_BACK, KEEP_FIRST_FEE, ONLY_COPY_QUESTION, OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_INSCRIBE_REMADE, OPEN_INSCRIBE_REPLACED, OPEN_SEND_REPLACED, OPEN_SEND_SENT, REPEAT_INSCRIBE } from 'ordpool-sdk';
import { cleanOutputFixture, inscribedAt0CoinAnswers, inscribedOutputFixture } from 'ordpool-sdk/testing';
import { AMOUNT_LEFT, esploraOf, impossibleInscribe, outputOf } from '../../src/app/components/_ordpool/open-sends/amount-left.fixture';
import { disconnect, INSCRIBED_COIN_INSCRIPTION, LEATHER, textFile, visit } from './form-harness';

/**
 * Real:   /cat21-mint and /inscribe on `ng serve -c ordpool-e2e`, the SDK's orchestrators, its list of open sends and its Leather signer; the transactions are really signed
 * Faked:  the network answers (form-harness), and a node that takes a transaction without a readable answer
 * Proves: what may have been sent stays on every page until the person closes it, whatever happens to the form and the wallet; the same file again needs a tick, also once the node has the first one; a reload does not offer the spent coin; a full browser storage stops nothing for good; the only copy of a second transaction can be copied, with a wallet outside the browser too; the amount of an inscription that became impossible comes back by one click on a page opened later, never while its coin cannot be read, and never past an asset nobody confirmed
 */
const SHOTS = path.resolve(__dirname, '../../test-results/open-sends');
/** The private key behind the harness wallet's payment address. */
const PAYMENT_KEY = new Uint8Array(32).fill(0x11);

const read = (raw: string): btc.Transaction =>
  btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });

interface Node { sent: btc.Transaction[]; known: Set<string>; confirmed: Set<string>; answers: boolean; spentBy: string | null }

/** A Leather that signs, and a node behind a gateway: while `answers` is false every send ends in a 502. */
async function silentNode(page: Page): Promise<Node> {
  const node: Node = { sent: [], known: new Set(), confirmed: new Set(), answers: false, spentBy: null };
  await page.exposeFunction('signWithPaymentKey', (psbtHex: string) => {
    const tx = btc.Transaction.fromPSBT(hex.decode(psbtHex));
    tx.signIdx(PAYMENT_KEY, 0);
    return hex.encode(tx.toPSBT());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { signWithPaymentKey: (h: string) => Promise<string>; LeatherProvider: unknown };
    w.LeatherProvider = { request: async (_method: string, params: { hex: string }) => ({ result: { hex: await w.signWithPaymentKey(params.hex) } }) };
  });
  const noAnswer = { status: 502, contentType: 'text/html', body: '<html><body>502 Bad Gateway</body></html>' };
  await page.route(/\/api\/txs\/test$/, (r) => r.fulfill({ json: (r.request().postDataJSON() as string[]).map((h) => ({ txid: read(h).id, allowed: true })) }));
  await page.route(/\/api\/tx$/, (r) => {
    const tx = read(r.request().postData() ?? '');
    node.sent.push(tx);
    if (!node.answers) { return r.fulfill(noAnswer); }
    node.known.add(tx.id);
    return r.fulfill({ body: tx.id });
  });
  await page.route(/\/api\/txs\/package$/, (r) => {
    const pair = (r.request().postDataJSON() as string[]).map(read);
    node.sent.push(...pair);
    if (!node.answers) { return r.fulfill(noAnswer); }
    pair.forEach(({ id }) => node.known.add(id));
    return r.fulfill({ json: { package_msg: 'success', 'tx-results': Object.fromEntries(pair.map(({ id }) => [id, { txid: id }])) } });
  });
  await page.route(/\/api\/tx\/[0-9a-f]{64}$/, (r) => (node.known.has(r.request().url().slice(-64))
    ? r.fulfill({ json: { txid: r.request().url().slice(-64), status: { confirmed: node.confirmed.has(r.request().url().slice(-64)) } } })
    : r.fulfill({ status: 404, body: 'Transaction not found' })));
  await page.route(/\/api\/tx\/[0-9a-f]{64}\/status$/, (r) => r.fulfill({ json: { confirmed: node.confirmed.has(r.request().url().slice(-71, -7)) } }));
  return node;
}

/** What spent the coin of the open send, in a block. Registered after `visit`, whose own answer says unspent. */
const spendElsewhere = (page: Page, txid: string) => page.route(/\/api\/tx\/[0-9a-f]{64}\/outspend\/\d+$/, (r) =>
  r.fulfill({ json: { spent: true, txid, vin: 0, status: { confirmed: true, block_height: 900_000, block_hash: '00'.repeat(32), block_time: 1_750_000_000 } } }));

/** The person raised the fee of `first` in their wallet: the same coins and outputs, and one more coin (`payer`) that pays for it, in the mempool. */
async function raiseFee(page: Page, node: Node, first: btc.Transaction, payer = '77'.repeat(32)): Promise<btc.Transaction> {
  const raised = new btc.Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true, version: first.version, lockTime: first.lockTime });
  const inputs = [...Array.from({ length: first.inputsLength }, (_, i) => first.getInput(i)), { txid: payer, index: 0, sequence: 0xfffffffd, finalScriptWitness: [new Uint8Array(64).fill(1)] }];
  for (let i = 0; i < first.outputsLength; i++) { raised.addOutput(first.getOutput(i)); }
  for (const { txid, index, sequence } of inputs) { raised.addInput({ txid, index, sequence }); }
  // Signatures come last: a signed transaction takes no further input or output.
  inputs.forEach(({ finalScriptWitness }, i) => raised.updateInput(i, { finalScriptWitness }, true));
  expect(raised.id).not.toBe(first.id);
  // A node drops what spends an output of the replaced one with it.
  [first, ...node.sent.filter((tx) => hex.encode(tx.getInput(0).txid ?? new Uint8Array()) === first.id)].forEach(({ id }) => node.known.delete(id));
  node.known.add(raised.id);
  await page.route(/\/api\/tx\/[0-9a-f]{64}\/outspend\/\d+$/, (r) => r.fulfill({ json: { spent: true, txid: raised.id, vin: 0, status: { confirmed: false } } }));
  await page.route(`**/api/tx/${raised.id}/hex`, (r) => r.fulfill({ body: raised.hex }));
  return raised;
}

/** The browser refuses to store the history while `window.storageIsFull` is set. */
const fullStorage = (page: Page, fromTheStart: boolean) => page.addInitScript((full) => {
  const w = window as unknown as { storageIsFull: boolean };
  w.storageIsFull = full;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key: string, value: string) {
    if (w.storageIsFull && key.startsWith('ordpool-wallet-history')) { throw new DOMException('full', 'QuotaExceededError'); }
    setItem.call(this, key, value);
  };
}, fromTheStart);
const setStorageFull = (page: Page, full: boolean) => page.evaluate((f) => { (window as unknown as { storageIsFull: boolean }).storageIsFull = f; }, full);

/** Another page inside the app, without a page load. */
const goTo = (page: Page, to: string) => page.evaluate((url) => { history.pushState({}, '', url); dispatchEvent(new PopStateEvent('popstate')); }, to);

const entries = (page: Page) => page.getByTestId('open-send');

/** Every advice about the fee on the screen, each with the place that gives it. */
const feeAdvice = (page: Page): Promise<string[][]> => page.locator('[data-testid$="fee-warning"]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-testid') ?? '', (e.textContent ?? '').trim()]));
/** From the block of `first` on there is nothing to advise. */
async function goesWithTheBlock(page: Page, node: Node, first: btc.Transaction): Promise<void> {
  node.confirmed.add(first.id);
  await expect.poll(async () => { await page.clock.runFor(15_000); return feeAdvice(page); }).toEqual([]);
}

/** One picture per width, and nothing of the list reaches past the screen or its box. */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    // Every width counts its own calm frames: `main` grows to the new width over 0.2 seconds.
    await page.evaluate(() => { const w = window as unknown as { lastBox?: string; calm?: number }; delete w.lastBox; w.calm = 0; scrollTo(0, 0); });
    await page.waitForTimeout(50);
    // The columns follow the new width over some frames; the picture shows where they end.
    await page.waitForFunction(() => {
      const w = window as unknown as { lastBox?: string; calm?: number };
      const box = JSON.stringify([...document.querySelectorAll('h1, form, [data-testid="open-send"]')].map((e) => e.getBoundingClientRect()));
      w.calm = box === w.lastBox ? (w.calm ?? 0) + 1 : 0;
      w.lastBox = box;
      return w.calm > 15;
    });
    const wide = await page.evaluate(() => [...document.querySelectorAll('[data-testid="open-send"], [data-testid="open-send"] *')]
      .filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth || e.getBoundingClientRect().left < 0).map((e) => e.outerHTML.slice(0, 120)));
    expect(wide, `${name} at ${width}`).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

/** Click the form's button once and wait for its sentence. */
async function send(page: Page, form: 'mint' | 'inscribe', file = 'open.txt'): Promise<string> {
  const button = page.getByTestId(form === 'mint' ? 'mint-cat-button' : 'inscribe-btn');
  if (form === 'inscribe') { await page.getByTestId('inscribe-file-input').setInputFiles(textFile(file)); }
  await expect(button).toBeEnabled();
  await button.click();
  const told = page.getByTestId(form === 'mint' ? 'mint-error' : 'inscribe-error-message');
  await expect(told).toBeVisible();
  return (await told.innerText()).trim();
}

/** The form says it itself, once, and its button stays off whatever changes, until the person starts over. */
async function toldByTheForm(page: Page, form: 'mint' | 'inscribe'): Promise<void> {
  const button = page.getByTestId(form === 'mint' ? 'mint-cat-button' : 'inscribe-btn');
  await expect(entries(page)).toHaveCount(0);
  await expect(button).toBeDisabled();
  await page.getByTestId(form === 'mint' ? 'cat21-fee-rate' : 'inscribe-fee-rate').fill('9');
  await expect(page.getByTestId('start-over')).toBeVisible();
  await expect(button).toBeDisabled();
  await look(page, `${form}-1-told-by-the-form`);
  await page.getByTestId('start-over').click();
  await expect(page.getByTestId('start-over')).toHaveCount(0);
}

test('mint: a send without an answer stays through a new form, another page and a disconnect, and goes when it is closed', async ({ page }) => {
  const node = await silentNode(page);
  await visit(page, '/cat21-mint', { wallet: true, coins: 'clean' });
  await send(page, 'mint');
  await toldByTheForm(page, 'mint');

  // Its card on this page says more than the list and can send again, so it speaks alone.
  await expect(page.getByTestId('history-card')).toHaveAttribute('data-txid', node.sent[0].id);
  await expect(entries(page)).toHaveCount(0);
  await look(page, 'mint-2-after-start-over');

  await goTo(page, '/inscribe');
  await expect(page.getByTestId('inscribe-file-input')).toBeAttached();
  await expect(entries(page)).toHaveCount(1);
  await expect(page.getByTestId('open-send-address')).toHaveAttribute('title', LEATHER.paymentAddress as string);
  await expect(page.getByTestId('open-send-txid')).toHaveAttribute('title', node.sent[0].id);
  await expect(page.getByTestId('open-send-fee-warning')).toHaveCount(0);
  const told = await page.getByTestId('open-send-sentence').innerText();
  expect(told).not.toBe('');

  await disconnect(page);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(told);
  await look(page, 'mint-3-other-page-disconnected');

  await page.getByTestId('open-send-close').click();
  await expect(entries(page)).toHaveCount(0);
});

test('inscribe: a send without an answer stays through a new form, another page and a disconnect, told in one place', async ({ page }) => {
  const node = await silentNode(page);
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await send(page, 'inscribe');
  await toldByTheForm(page, 'inscribe');

  // The box has the way to send the reveal again, so it speaks alone, with the advice about the fee.
  await expect(page.getByTestId('inscribe-reveal-pending-commit')).toHaveAttribute('title', node.sent[0].id);
  await expect(page.getByText(KEEP_FIRST_FEE)).toHaveCount(1);
  await expect(page.getByTestId('inscribe-reveal-fee-warning')).toHaveText(KEEP_FIRST_FEE);
  await expect(entries(page)).toHaveCount(0);
  await look(page, 'inscribe-2-after-start-over');

  await goTo(page, '/cat21-mint');
  await expect(page.getByTestId('mint-cat-button')).toBeAttached();
  await expect(page.getByTestId('signed-reveal-notice')).toBeVisible();
  await expect(entries(page)).toHaveCount(0);
  await disconnect(page);
  await expect(page.getByTestId('signed-reveal-notice')).toBeVisible();
  await look(page, 'inscribe-3-other-page-disconnected');
});

test('the same file again needs a tick, and then goes out', async ({ page }) => {
  const node = await silentNode(page);
  await visit(page, '/inscribe', { wallet: true, coins: 'both' });
  await send(page, 'inscribe', 'twice.txt');
  await page.getByTestId('start-over').click();
  const before = node.sent.length;
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('another.txt'));
  await expect(page.getByTestId('inscribe-repeat')).toHaveCount(0);
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('twice.txt'));
  await expect(page.getByTestId('inscribe-repeat-warning')).toHaveText(REPEAT_INSCRIBE.file.warning);
  await expect(page.getByTestId('inscribe-btn')).toBeDisabled();
  await look(page, 'repeat-1-asked');
  expect(node.sent).toHaveLength(before);

  node.answers = true;
  await page.getByLabel(REPEAT_INSCRIBE.file.confirm).check();
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await page.getByTestId('inscribe-btn').click();
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  await expect(page.getByTestId('inscribe-fee-warning')).toHaveText(KEEP_FIRST_FEE);
  expect(node.sent).toHaveLength(before + 2);
  await look(page, 'repeat-2-sent');
});

test('the same file still needs the tick once the node has the first one, until its entry is closed', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'both' });
  await send(page, 'inscribe', 'twice.txt');
  await page.getByTestId('start-over').click();
  node.sent.forEach(({ id }) => node.known.add(id));
  await page.clock.runFor(16_000);
  await expect(entries(page)).toHaveAttribute('data-state', 'sent');
  // The box beside the button said that the second one is missing.
  await expect(page.getByTestId('inscribe-reveal-pending')).toHaveCount(0);
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('twice.txt'));
  await expect(page.getByTestId('inscribe-repeat-warning')).toHaveText(REPEAT_INSCRIBE.file.warning);
  await expect(page.getByTestId('inscribe-btn')).toBeDisabled();
  await look(page, 'repeat-3-first-one-is-sent');
  await page.getByTestId('open-send-close').click();
  await expect(entries(page)).toHaveCount(0);
  await expect(page.getByTestId('inscribe-repeat')).toHaveCount(0);
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
});

test('after a reload the same file needs a tick although the first one went out, and another file does not', async ({ page }) => {
  const node = await silentNode(page);
  node.answers = true;
  await visit(page, '/inscribe', { wallet: true, coins: 'both' });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('twice.txt'));
  await page.getByTestId('inscribe-btn').click();
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('history-tile')).toBeVisible();
  await expect(entries(page)).toHaveCount(0);
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('another.txt'));
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await expect(page.getByTestId('inscribe-repeat')).toHaveCount(0);
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('twice.txt'));
  await expect(page.getByTestId('inscribe-repeat-warning')).toHaveText(REPEAT_INSCRIBE.file.warning);
  await expect(page.getByTestId('inscribe-btn')).toBeDisabled();
  await look(page, 'repeat-4-after-a-reload');
  await page.getByLabel(REPEAT_INSCRIBE.file.confirm).check();
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
});

test('a full browser storage: the page says it, the button stays on, and the next click goes through', async ({ page }) => {
  const node = await silentNode(page);
  node.answers = true;
  await fullStorage(page, true);
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  expect(await send(page, 'inscribe')).toContain('Your browser could not save the second transaction');
  expect(node.sent).toEqual([]);
  await expect(page.getByTestId('start-over')).toHaveCount(0);
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await look(page, 'storage-full');
  await setStorageFull(page, false);
  await page.getByTestId('inscribe-btn').click();
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  expect(node.sent).toHaveLength(2);
});

test('a wallet outside the browser and a storage that fills up while it signs: the second transaction can be copied', async ({ page }) => {
  await silentNode(page);
  await fullStorage(page, false);
  await page.addInitScript((w) => { localStorage.setItem('LAST_CONNECTED_WALLET', w); }, JSON.stringify({ ...LEATHER, type: 'xpub' }));
  await visit(page, '/inscribe', { wallet: false, coins: 'clean' });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('outside.txt'));
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await page.getByTestId('inscribe-btn').click();
  const commit = btc.Transaction.fromPSBT(base64.decode(await page.getByTestId('psbt-export-unsigned').inputValue()));
  commit.signIdx(PAYMENT_KEY, 0);
  const signed = base64.encode(commit.toPSBT());
  commit.finalize();
  await setStorageFull(page, true);
  await page.evaluate(() => localStorage.removeItem('ordpool-wallet-history'));
  await page.getByTestId('psbt-export-signed').fill(signed);
  await page.getByTestId('psbt-export-submit').click();
  await expect(page.getByTestId('inscribe-error-message')).toBeVisible();
  await expect(page.getByTestId('inscribe-btn')).toBeDisabled();
  await look(page, 'outside-1-at-the-form');
  await goTo(page, '/cat21-mint');
  await expect(entries(page)).toHaveCount(1);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await page.getByTestId('open-send-copy-second').click();
  const second = read(await page.getByTestId('open-send-second-hex').inputValue());
  expect(hex.encode(second.getInput(0).txid ?? new Uint8Array())).toBe(commit.id);
  await look(page, 'outside-2-copied');
});

test('after a reload the page says what may be out and does not offer its coin; it goes by itself once the node has it', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/cat21-mint', { wallet: true, coins: 'clean' });
  await send(page, 'mint');
  await page.reload();
  await expect(page.getByTestId('history-card')).toHaveAttribute('data-txid', node.sent[0].id);
  await expect(entries(page)).toHaveCount(0);
  await expect(page.getByTestId('funding-insufficient-message')).toBeVisible();
  await expect(page.getByTestId('mint-cat-button')).toBeDisabled();
  await look(page, 'reload-1-mint-page');
  await goTo(page, '/inscribe');
  await expect(entries(page)).toHaveCount(1);
  await expect(page.getByTestId('open-send')).toHaveAttribute('data-state', 'unclear');
  await look(page, 'reload-2-other-page');
  node.known.add(node.sent[0].id);
  await page.clock.runFor(16_000);
  await expect(entries(page)).toHaveCount(0);
});

test('an open send turns into sent, with a link, when the node has it after all', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/cat21-mint', { wallet: true, coins: 'clean' });
  await send(page, 'mint');
  await page.getByTestId('start-over').click();
  node.known.add(node.sent[0].id);
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_SEND_SENT);
  await expect(page.getByTestId('open-send-txid')).toHaveAttribute('href', `/tx/${node.sent[0].id}`);
  // The past mints say the same: it waits for its block, nothing is left to do.
  await expect(page.getByTestId('history-card')).toHaveCount(0);
  await expect(page.getByTestId('history-tile')).toHaveAttribute('data-finding', 'waiting');
  await look(page, 'sent');
});

test('an open send whose coin another transaction took says that it is over', async ({ page }) => {
  await silentNode(page);
  await page.clock.install();
  await visit(page, '/cat21-mint', { wallet: true, coins: 'clean' });
  await send(page, 'mint');
  await page.getByTestId('start-over').click();
  await spendElsewhere(page, 'dead'.repeat(16));
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('history-card')).toHaveAttribute('data-finding', 'replaced-confirmed');
  await expect(entries(page)).toHaveCount(0);
  await look(page, 'replaced-1-mint-page');
  await goTo(page, '/inscribe');
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_SEND_REPLACED);
  await look(page, 'replaced-2-other-page');
});

test('the first transaction gets a higher fee in the wallet: the second one is made again, sent, and told in one place', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await send(page, 'inscribe');
  await page.getByTestId('start-over').click();
  await expect(page.getByTestId('inscribe-reveal-pending')).toHaveCount(1);
  const pair = node.sent.slice(0, 2);
  const raised = await raiseFee(page, node, pair[0]);
  node.sent.length = 0;
  node.answers = true;
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_REMADE);
  await expect(page.getByTestId('open-send-txid')).toHaveAttribute('href', `/tx/${raised.id}`);
  // Sent once, for the new first one, with the outputs the person confirmed.
  await expect.poll(() => node.sent.map((tx) => hex.encode(tx.getInput(0).txid ?? new Uint8Array()))).toEqual([raised.id]);
  expect(node.sent[0].getOutput(0)).toEqual(pair[1].getOutput(0));
  await expect(page.getByTestId('inscribe-reveal-pending')).toHaveCount(0);
  await expect.poll(() => feeAdvice(page)).toEqual([['open-send-fee-warning', FEE_RAISED_KEEP_PAGE]]);
  await look(page, 'remade-1-inscribe-page');
  await goTo(page, '/cat21-mint');
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_REMADE);
  await expect.poll(() => feeAdvice(page)).toEqual([['open-send-fee-warning', FEE_RAISED_KEEP_PAGE]]);
  await look(page, 'remade-2-other-page');
  await goesWithTheBlock(page, node, raised);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_REMADE);
  await look(page, 'remade-3-in-a-block');
});

test('a success whose first transaction then gets a higher fee: its box, its card and its file name follow the new pair', async ({ page }) => {
  const node = await silentNode(page);
  node.answers = true;
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await page.getByTestId('inscribe-file-input').setInputFiles(textFile('open.txt'));
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await page.getByTestId('inscribe-btn').click();
  const [commit, reveal] = [page.getByTestId('inscribe-commit-txid'), page.getByTestId('inscribe-reveal-txid')];
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  const pair = node.sent.slice(0, 2);
  await expect(commit).toHaveAttribute('href', `/tx/${pair[0].id}`);
  await expect(reveal).toHaveAttribute('href', `/tx/${pair[1].id}`);
  await expect(entries(page)).toHaveCount(0);
  expect(await feeAdvice(page)).toEqual([['inscribe-fee-warning', KEEP_FIRST_FEE]]);
  const raised = await raiseFee(page, node, pair[0]);
  node.known.delete(pair[1].id);
  node.sent.length = 0;
  await page.clock.runFor(16_000);
  await expect(commit).toHaveAttribute('href', `/tx/${raised.id}`);
  expect(node.sent.map((tx) => hex.encode(tx.getInput(0).txid ?? new Uint8Array()))).toEqual([raised.id]);
  await expect(reveal).toHaveAttribute('href', `/tx/${node.sent[0].id}`);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_REMADE);
  await expect(page.getByTestId('inscribe-fee-warning')).toHaveText(FEE_RAISED_KEEP_PAGE);
  await look(page, 'success-remade-1-box');
  await page.getByTestId('inscribe-another').click();
  // Nothing on this page asks for the list again: it is read because the first transaction was replaced.
  const card = page.locator(`[data-txid="${raised.id}"]`);
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('history-title')).toHaveText('open.txt');
  await look(page, 'success-remade-2-past-ones');
});

test('the first transaction gets a higher fee twice, and the second time the new second one does not go out: box and card say to keep the page open; after a reload they say to leave the fee alone, and the cards of the replaced ones say nothing', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await send(page, 'inscribe');
  await page.getByTestId('start-over').click();
  await expect.poll(() => feeAdvice(page)).toEqual([['inscribe-reveal-fee-warning', KEEP_FIRST_FEE]]);
  const raised = await raiseFee(page, node, node.sent[0]);
  node.answers = true;
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_REMADE);
  node.answers = false;
  const again = await raiseFee(page, node, raised, '78'.repeat(32));
  const both = (advice: string) => [['inscribe-reveal-fee-warning', advice], ['history-fee-warning', advice]];
  await expect.poll(async () => { await page.clock.runFor(15_000); return feeAdvice(page); }).toEqual(both(FEE_RAISED_KEEP_PAGE));
  await expect(page.getByTestId('inscribe-reveal-pending-commit')).toHaveAttribute('title', again.id);
  await look(page, 'raised-twice-1-not-out');
  // The key that makes the second one again was only in the page.
  await page.reload();
  const card = page.locator(`[data-testid="history-card"][data-txid="${again.id}"]`);
  await expect.poll(async () => { await page.clock.runFor(15_000); return card.getAttribute('data-finding'); }).toBe('commit-only');
  await expect(card.getByTestId('history-fee-warning')).toHaveText(KEEP_FIRST_FEE);
  await expect(page.getByTestId('inscribe-reveal-pending-commit')).toHaveAttribute('title', again.id);
  // The cards of the replaced ones stay, and say nothing about a fee nobody can raise.
  await expect(page.getByTestId('history-card')).toHaveCount(3);
  await expect.poll(async () => { await page.clock.runFor(15_000); return feeAdvice(page); }).toEqual(both(KEEP_FIRST_FEE));
  await look(page, 'raised-twice-2-after-a-reload');
});

test('a new second transaction is out for one that was only in the page: closing asks until the browser has stored the new pair', async ({ page }) => {
  const node = await silentNode(page);
  await fullStorage(page, true);
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  // The coin is spent and the node does not know by whom, so the commit may be out.
  let signed: string[] = [];
  await page.route(/\/api\/txs\/test$/, (r) => {
    signed = r.request().postDataJSON() as string[];
    return r.fulfill({ json: signed.map((h) => ({ txid: read(h).id, allowed: false, 'reject-reason': 'bad-txns-inputs-missingorspent' })) });
  });
  await send(page, 'inscribe');
  await expect(page.getByTestId('inscribe-reveal-unsaved')).toHaveCount(1);
  const raised = await raiseFee(page, node, read(signed[0]));
  node.answers = true;
  await page.clock.runFor(16_000);
  await expect.poll(() => node.sent.map((tx) => hex.encode(tx.getInput(0).txid ?? new Uint8Array()))).toEqual([raised.id]);
  await expect(page.getByTestId('inscribe-reveal-unsaved')).toHaveCount(0);
  // The key of the new pair is only here, and the fee can be raised once more.
  const asking = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asking;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await setStorageFull(page, false);
  await expect.poll(async () => { await page.clock.runFor(15_000); return page.evaluate(() => localStorage.getItem('ordpool-wallet-history-mainnet') ?? ''); }).toContain(raised.id);
  // The page hears of it at the end of the round, once the node has answered.
  await expect.poll(async () => { await page.clock.runFor(1_000); return page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true }))); }).toBe(false);
  let asked = false;
  page.on('dialog', (d) => { asked = true; void d.accept(); });
  await page.reload();
  expect(asked).toBe(false);
});

test('a closed success comes back when the node has lost the transaction', async ({ page }) => {
  const node = await silentNode(page);
  await page.clock.install();
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  await send(page, 'inscribe');
  await page.getByTestId('start-over').click();
  node.sent.forEach(({ id }) => node.known.add(id));
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_SEND_SENT);
  await page.getByTestId('open-send-close').click();
  await expect(entries(page)).toHaveCount(0);
  node.known.clear();
  await goTo(page, '/cat21-mint');
  await expect.poll(async () => { await page.clock.runFor(60_000); return entries(page).count(); }).toBe(1);
  await expect(page.getByTestId('open-send')).toHaveAttribute('data-state', 'unclear');
  await look(page, 'lost-again');
});

test('the only copy: closing asks first, copying offers the exact transaction, and giving it up ends the question of the browser', async ({ page }) => {
  const node = await silentNode(page);
  await fullStorage(page, true);
  // A page without a clipboard, as on an origin that is not secure.
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); });
  let signed: string[] = [];
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  // The coin is spent and the node does not know by whom (Core's reason for it), so the commit may be out.
  await page.route(/\/api\/txs\/test$/, (r) => {
    signed = r.request().postDataJSON() as string[];
    return r.fulfill({ json: signed.map((h) => ({ txid: read(h).id, allowed: false, 'reject-reason': 'bad-txns-inputs-missingorspent' })) });
  });
  await send(page, 'inscribe');
  await expect(page.getByTestId('inscribe-reveal-unsaved')).toBeVisible();
  await expect(entries(page)).toHaveCount(0);
  await look(page, 'only-copy-1-at-the-form');
  await goTo(page, '/cat21-mint');
  await expect(entries(page)).toHaveCount(1);
  await page.getByTestId('open-send-copy-second').click();
  await expect(page.getByTestId('open-send-second-hex')).toHaveValue(signed[1]);
  await look(page, 'only-copy-2-copy-by-hand');
  await page.getByTestId('open-send-close').click();
  await expect(page.getByTestId('open-send-question')).toContainText(ONLY_COPY_QUESTION.question);
  await look(page, 'only-copy-3-asked');
  await page.getByTestId('open-send-keep').click();
  await expect(entries(page)).toHaveCount(1);
  await page.getByTestId('open-send-close').click();
  await page.getByTestId('open-send-close-anyway').click();
  await expect(entries(page)).toHaveCount(0);
  await goTo(page, '/inscribe');
  await expect(page.getByTestId('inscribe-file-input')).toBeAttached();
  await expect(page.getByTestId('inscribe-reveal-unsaved')).toHaveCount(0);
  let asked = false;
  page.on('dialog', (d) => { asked = true; void d.accept(); });
  const closed = page.waitForEvent('close');
  await page.close({ runBeforeUnload: true });
  await closed;
  expect(asked).toBe(false);
  expect(node.sent).toEqual([]);
});

/** What the coin of the amount carries, as our two ord instances tell it. */
type OnTheAmount = 'nothing' | 'unreadable' | 'inscription-in-front' | 'inscription-at-the-end';

/** A page opened later, nobody connected: the browser kept an inscription that became impossible, and the amount set aside for it is still there. */
async function openedLater(page: Page, path: string, on: OnTheAmount = 'nothing', amount = AMOUNT_LEFT, sentence = OPEN_INSCRIBE_AMOUNT_LEFT) {
  const { entry, coinOfTheAmount, ...impossible } = impossibleInscribe(0, amount);
  const [known, sent] = [new Set<string>(), [] as string[]];
  const world = { on, known, sent, refusal: null as string | null };
  await visit(page, path, { wallet: false });
  const esplora = esploraOf({ entry, coinOfTheAmount, ...impossible }, known);
  await page.route(/\/api(\/tx\/[0-9a-f]{64}(\/hex|\/status|\/outspend\/\d+)?|\/blocks\/tip\/height)$/, (r) => r.fulfill(esplora(r.request().url().split('/api')[1])));
  await page.route(/\/api\/tx$/, (r) => {
    const raw = r.request().postData() ?? '';
    if (world.refusal !== null) { return r.fulfill({ status: 400, body: world.refusal }); }
    sent.push(raw);
    known.add(read(raw).id);
    return r.fulfill({ body: read(raw).id });
  });
  await page.route(new RegExp(`^https://ord\\.(ordpool|cat21)\\.space/output/${coinOfTheAmount}`), async (r) => {
    if (world.on === 'unreadable') { return r.fulfill({ status: 503, body: 'busy' }); }
    const { ord, cat21Ord } = world.on === 'nothing' ? cleanOutputFixture() : inscribedOutputFixture(INSCRIBED_COIN_INSCRIPTION);
    const start = cleanOutputFixture().ord.sat_ranges[0][0];
    return r.fulfill({ json: { ...(r.request().url().includes('cat21') ? cat21Ord : ord), value: amount, sat_ranges: [[start, start + amount]], address: LEATHER.paymentAddress } });
  });
  await page.route(/^https:\/\/ord\.ordpool\.space\/inscription\//, (r) => r.fulfill({ json: {
    ...Object.values(inscribedAt0CoinAnswers().ordInscriptions)[0], id: INSCRIBED_COIN_INSCRIPTION, address: LEATHER.paymentAddress, value: AMOUNT_LEFT,
    satpoint: `${coinOfTheAmount}:${world.on === 'inscription-at-the-end' ? AMOUNT_LEFT - 1 : 0}`,
  } }));
  await page.evaluate((e) => localStorage.setItem('ordpool-wallet-history-mainnet', JSON.stringify([e])), entry);
  await page.reload();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(sentence);
  return world;
}

test('get the amount back: offered on every page without a wallet, sent by one click, and known after a reload', async ({ page }) => {
  const world = await openedLater(page, '/cat21-mint');
  const button = page.getByTestId('amount-back-button');
  await expect(button).toHaveText(GET_AMOUNT_BACK);
  await expect(button).toBeEnabled();
  await expect(page.getByTestId('amount-back-address')).toHaveAttribute('title', LEATHER.paymentAddress as string);
  await expect(page.getByTestId('amount-back-fee-rate')).toHaveValue('12.34');
  await look(page, 'amount-1-offered');

  // One place tells it on the page with the list of past inscriptions too.
  await goTo(page, '/inscribe');
  await expect(page.getByTestId('inscribe-file-input')).toBeAttached();
  await expect(page.getByText(OPEN_INSCRIBE_AMOUNT_LEFT)).toHaveCount(1);
  await expect(page.getByTestId('history-card')).toHaveCount(0);

  await page.getByTestId('amount-back').getByTestId('fee-tile').first().click();
  await expect(page.getByTestId('amount-back-fee-rate')).toHaveValue('0.12');
  await expect(button).toBeEnabled();
  const shown = (await page.getByTestId('amount-back-amount').innerText()).split('sats')[0].replace(/\D/g, '');
  await look(page, 'amount-2-another-fee');
  expect(world.sent).toEqual([]);
  await button.click();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(AMOUNT_BACK_SENT);
  expect(world.sent.map(outputOf)).toEqual([{ address: LEATHER.paymentAddress, sats: Number(shown) }]);
  await expect(page.getByTestId('open-send-txid')).toHaveAttribute('href', `/tx/${read(world.sent[0]).id}`);
  await expect(page.getByTestId('amount-back')).toHaveCount(0);
  await look(page, 'amount-3-sent');

  await page.reload();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(AMOUNT_BACK_SENT);
  await expect(page.getByText(AMOUNT_BACK_SENT)).toHaveCount(1);
  expect(world.sent).toHaveLength(1);
});

test('get the amount back: a coin that cannot be read is not sent, and is read again by itself', async ({ page }) => {
  await page.clock.install();
  const world = await openedLater(page, '/cat21-mint', 'unreadable');
  await page.clock.runFor(1_000);
  await expect(page.getByTestId('amount-back-blocked')).toBeVisible();
  await expect(page.getByTestId('amount-back-button')).toBeDisabled();
  await look(page, 'amount-4-unreadable');
  world.on = 'nothing';
  await page.clock.runFor(16_000);
  await expect(page.getByTestId('amount-back-blocked')).toHaveCount(0);
  await expect(page.getByTestId('amount-back-button')).toBeEnabled();
});

test('get the amount back: a fee that is too high says so, and a lower fee rate brings the amount back', async ({ page }) => {
  const world = await openedLater(page, '/cat21-mint');
  const [button, blocked] = [page.getByTestId('amount-back-button'), page.getByTestId('amount-back-blocked')];
  await expect(button).toBeEnabled();
  await page.getByTestId('amount-back-fee-rate').fill('200');
  await expect(blocked).toContainText('fee');
  await expect(button).toBeDisabled();
  await expect(page.getByTestId('amount-back-amount')).toHaveCount(0);
  await look(page, 'amount-7-fee-too-high');
  await page.getByTestId('amount-back-fee-rate').fill('2');
  await expect(blocked).toHaveCount(0);
  await expect(page.getByTestId('amount-back-amount')).toBeVisible();
  await expect(button).toBeEnabled();
  expect(world.sent).toEqual([]);
});

test('get the amount back: an amount too small at every fee rate is not offered', async ({ page }) => {
  const world = await openedLater(page, '/cat21-mint', 'nothing', 300, OPEN_INSCRIBE_REPLACED);
  const [button, blocked] = [page.getByTestId('amount-back-button'), page.getByTestId('amount-back-blocked')];
  await expect(blocked).toContainText('too small');
  await expect(button).toBeDisabled();
  await look(page, 'amount-8-too-small');
  await page.getByTestId('amount-back-fee-rate').fill('0.1');
  await expect(blocked).toContainText('too small');
  await expect(button).toBeDisabled();
  expect(world.sent).toEqual([]);
});

test('get the amount back: an inscription in front goes with it to the ordinals address, unasked', async ({ page }) => {
  const world = await openedLater(page, '/cat21-mint', 'inscription-in-front');
  await expect(page.getByTestId('amount-back-address')).toHaveAttribute('title', LEATHER.ordinalsAddress as string);
  await expect(page.getByTestId('amount-back').getByRole('checkbox')).toHaveCount(0);
  await page.getByTestId('amount-back-button').click();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(AMOUNT_BACK_SENT);
  expect(world.sent.map((raw) => outputOf(raw).address)).toEqual([LEATHER.ordinalsAddress]);
});

test('get the amount back: an inscription the miner would get is named and needs a tick; a refusal is told and loses nothing', async ({ page }) => {
  const world = await openedLater(page, '/cat21-mint', 'inscription-at-the-end');
  const [button, tick] = [page.getByTestId('amount-back-button'), page.getByTestId('amount-back').getByRole('checkbox')];
  await expect(tick).not.toBeChecked();
  await expect(button).toBeDisabled();
  await look(page, 'amount-5-asks');
  await tick.check();
  world.refusal = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 10 < 111"}';
  await button.click();
  await expect(page.getByTestId('amount-back-failure')).toBeVisible();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_AMOUNT_LEFT);
  await look(page, 'amount-6-refused');
  expect(world.sent).toEqual([]);
  world.refusal = null;
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(AMOUNT_BACK_SENT);
  expect(world.sent).toHaveLength(1);
});
