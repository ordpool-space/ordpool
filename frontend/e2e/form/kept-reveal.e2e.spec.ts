import { test, expect, Page } from '@playwright/test';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { textFile, visit } from './form-harness';

/**
 * Real:   /inscribe on `ng serve -c ordpool-e2e`, the SDK's orchestrator, its Leather signer and its package transport; the commit is really signed
 * Faked:  the network answers (form-harness), and a node that takes the commit and refuses the reveal
 * Proves: the signed reveal of a commit that is out survives leaving the page and reloading it, at every moment, and can be sent again
 */

/** The private key behind the harness wallet's payment address. */
const PAYMENT_KEY = new Uint8Array(32).fill(0x11);
const REFUSED = 'sendrawtransaction RPC error: {"code":-26,"message":"mempool full"}';

interface Node { commitTxId: string; revealTxId: string; revealHex: string; resent: string[]; takesReveal: boolean; known: Set<string> }

const txidOf = (raw: string): string =>
  btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }).id;

/** A Leather that signs, and a node that passes the dry run, then keeps the commit and refuses the reveal. */
async function commitOnlyNode(page: Page, holdPackage?: Promise<void>): Promise<Node> {
  const node: Node = { commitTxId: '', revealTxId: '', revealHex: '', resent: [], takesReveal: false, known: new Set() };
  await page.exposeFunction('signWithPaymentKey', (psbtHex: string) => {
    const tx = btc.Transaction.fromPSBT(hex.decode(psbtHex));
    tx.signIdx(PAYMENT_KEY, 0);
    return hex.encode(tx.toPSBT());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { signWithPaymentKey: (h: string) => Promise<string>; LeatherProvider: unknown };
    w.LeatherProvider = { request: async (_method: string, params: { hex: string }) => ({ result: { hex: await w.signWithPaymentKey(params.hex) } }) };
  });
  await page.route(/\/api\/txs\/test$/, (r) => r.fulfill({ json: (r.request().postDataJSON() as string[]).map((h) => ({ txid: txidOf(h), allowed: true })) }));
  await page.route(/\/api\/txs\/package$/, async (r) => {
    const [commit, reveal] = r.request().postDataJSON() as string[];
    Object.assign(node, { commitTxId: txidOf(commit), revealTxId: txidOf(reveal), revealHex: reveal });
    await holdPackage;
    node.known.add(node.commitTxId);
    await r.fulfill({ json: { package_msg: 'transaction failed', 'tx-results': {
      commit: { txid: node.commitTxId }, reveal: { txid: node.revealTxId, error: 'mempool full' },
    } } }).catch(() => undefined); // why: the page that asked may be gone, which is what the test does
  });
  // Our electrs for a transaction it holds and for one it has never seen
  // (api.ordpool.space, captured 2026-12-22); the status path answers 200 for both.
  await page.route(/\/api\/tx\/[0-9a-f]{64}$/, (r) => node.known.has(r.request().url().slice(-64))
    ? r.fulfill({ json: { txid: r.request().url().slice(-64), status: { confirmed: false } } })
    : r.fulfill({ status: 404, body: 'Transaction not found' }));
  await page.route(/\/api\/tx\/[0-9a-f]{64}\/status$/, (r) => r.fulfill({ json: { confirmed: false } }));
  await page.route(/\/api\/tx$/, (r) => {
    node.resent.push(r.request().postData() ?? '');
    return node.takesReveal ? r.fulfill({ body: node.revealTxId }) : r.fulfill({ status: 400, body: REFUSED });
  });
  return node;
}

async function inscribe(page: Page, batch = false): Promise<void> {
  await visit(page, '/inscribe', { wallet: true, coins: 'clean' });
  if (batch) {
    await page.getByTestId('inscribe-mode-batch').click();
    await page.getByTestId('inscribe-batch-input').setInputFiles([textFile('kept-1.txt'), textFile('kept-2.txt')]);
  } else {
    await page.getByTestId('inscribe-file-input').setInputFiles(textFile('kept.txt'));
  }
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await page.getByTestId('inscribe-btn').click();
}

/** The box is there for exactly this pair, and its button gets the very same reveal out. */
async function expectRecoverable(page: Page, node: Node): Promise<void> {
  await expect(page.getByTestId('inscribe-reveal-pending-commit')).toHaveAttribute('title', node.commitTxId);
  await expect(page.getByTestId('inscribe-reveal-pending-reveal')).toHaveAttribute('title', node.revealTxId);
  node.takesReveal = true;
  node.resent.length = 0;
  await page.getByTestId('inscribe-reveal-resend').click();
  await expect(page.getByTestId('inscribe-reveal-resend-sent')).toBeVisible();
  await expect(page.getByTestId('inscribe-reveal-pending')).not.toContainText('its reveal is not');
  expect(node.resent).toEqual([node.revealHex]);
}

/** Leave /inscribe inside the app and come back, without a page load. */
const toMint = (page: Page) => page.evaluate(() => { history.pushState({}, '', '/cat21-mint'); dispatchEvent(new PopStateEvent('popstate')); });
const toInscribe = (page: Page) => page.evaluate(() => { history.pushState({}, '', '/inscribe'); dispatchEvent(new PopStateEvent('popstate')); });

test('the box stays after a change of page and back', async ({ page }) => {
  const node = await commitOnlyNode(page);
  await inscribe(page);
  await expect(page.getByTestId('inscribe-reveal-pending')).toBeVisible();
  await toMint(page);
  await expect(page.getByTestId('mint-cat-button')).toBeVisible();
  await toInscribe(page);
  await expectRecoverable(page, node);
});

test('the box stays after a reload', async ({ page }) => {
  const node = await commitOnlyNode(page);
  await inscribe(page);
  await expect(page.getByTestId('inscribe-reveal-pending')).toBeVisible();
  await page.reload();
  await expectRecoverable(page, node);
});

test('the page is left while the pair is being sent: the box is there on return', async ({ page }) => {
  let answer = (): void => undefined;
  const node = await commitOnlyNode(page, new Promise<void>((r) => { answer = r; }));
  await inscribe(page);
  await expect.poll(() => node.revealHex).not.toBe('');
  await toMint(page);
  await expect(page.getByTestId('mint-cat-button')).toBeVisible();
  answer();
  await expect.poll(() => node.resent.length).toBe(3);
  await toInscribe(page);
  await expectRecoverable(page, node);
});

test('the page is reloaded while the pair is being sent: the box is there afterwards', async ({ page }) => {
  let answer = (): void => undefined;
  const node = await commitOnlyNode(page, new Promise<void>((r) => { answer = r; }));
  await inscribe(page);
  await expect.poll(() => node.revealHex).not.toBe('');
  answer();
  await expect.poll(() => node.known.size).toBe(1);
  await page.reload();
  await expectRecoverable(page, node);
});

test('the node has the commit only after the reload: a later lookup finds it', async ({ page }) => {
  const node = await commitOnlyNode(page, new Promise<void>(() => undefined));
  await inscribe(page);
  await expect.poll(() => node.revealHex).not.toBe('');
  const asked = page.waitForRequest(new RegExp(`/api/tx/${node.commitTxId}$`));
  await page.clock.install();
  await page.reload();
  await (await asked).response();
  await expect(page.getByTestId('inscribe-file-input')).toBeAttached();
  await expect(page.getByTestId('inscribe-reveal-pending')).toHaveCount(0);
  node.known.add(node.commitTxId);
  await page.clock.runFor(10_000);
  await expectRecoverable(page, node);
});

test('a batch is kept with every inscription id, and other pages lead back to it', async ({ page }) => {
  const node = await commitOnlyNode(page);
  await inscribe(page, true);
  await expect(page.getByTestId('inscribe-reveal-pending')).toBeVisible();
  const [record] = await page.evaluate(() => JSON.parse(localStorage.getItem('ordpool-signed-reveals-mainnet') ?? '[]') as { inscriptionIds: string[] }[]);
  expect(record.inscriptionIds).toEqual([`${node.revealTxId}i0`, `${node.revealTxId}i1`]);
  await page.goto('/cat21-mint');
  await expect(page.getByTestId('signed-reveal-notice')).toContainText('signed but not sent yet');
  await page.getByTestId('signed-reveal-notice-link').click();
  await expect(page.getByTestId('signed-reveal-notice')).toHaveCount(0);
  await expectRecoverable(page, node);
});

test('a reveal the network takes on the next page load is sent without a word', async ({ page }) => {
  const node = await commitOnlyNode(page);
  await inscribe(page);
  await expect(page.getByTestId('inscribe-reveal-pending')).toBeVisible();
  node.takesReveal = true;
  node.resent.length = 0;
  await page.goto('/cat21-mint');
  await expect.poll(() => node.resent).toEqual([node.revealHex]);
  await expect(page.getByTestId('mint-cat-button')).toBeVisible();
  await expect(page.getByTestId('signed-reveal-notice')).toHaveCount(0);
});

test('a pair the browser cannot save is not sent, and the page says why', async ({ page }) => {
  const node = await commitOnlyNode(page);
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('ordpool-signed-reveals')) { throw new DOMException('full', 'QuotaExceededError'); }
      setItem.call(this, key, value);
    };
  });
  await inscribe(page);
  await expect(page.getByTestId('inscribe-error-message')).toHaveText('Your browser could not save the second transaction, so nothing was sent. Free up storage for this site or leave private browsing, then try again.');
  expect(node.revealHex).toBe('');
  expect(node.resent).toEqual([]);
});

for (const batch of [false, true]) {
  test(`after a failed save, a rejection in the wallet is told as a rejection (${batch ? 'batch' : 'single'})`, async ({ page }) => {
    await commitOnlyNode(page);
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key.startsWith('ordpool-signed-reveals')) { throw new DOMException('full', 'QuotaExceededError'); }
        setItem.call(this, key, value);
      };
    });
    await inscribe(page, batch);
    const error = page.getByTestId('inscribe-error-message');
    await expect(error).toContainText('Your browser could not save the second transaction');
    await page.evaluate(() => {
      (window as unknown as { LeatherProvider: { request: () => Promise<never> } }).LeatherProvider.request =
        () => Promise.reject({ error: { code: 4001, message: 'User rejected request' } });
    });
    await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
    await page.getByTestId('inscribe-btn').click();
    await expect(error).toContainText(/reject|cancel|declin/i);
    await expect(error).not.toContainText('could not save');
  });
}
