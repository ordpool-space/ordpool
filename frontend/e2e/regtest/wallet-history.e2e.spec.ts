/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + rbitcoin (SDK consumer-environment), cat21-ord, ord-stock, no extension: a watch-only tpub from makeWatchOnlyTestAccount (ordpool-sdk), its PSBT signed outside the browser with that account's key
 * Faked:  in the mint test the answer to the first send, so the node never hears of the mint; ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-esplora-stub.mjs stands in for both (/api/* proxied to rbitcoin)
 * Proves: "Your past mints": a mint that got lost on its way is "Not found" after a reload, with the wallet still connected and without one, a click on "Send again" sends exactly the kept transaction, and once in a block it is "Confirmed" with the number cat21-ord gives it, which the page asks with the one Accept header ord.cat21.space answers; "Your past inscriptions": an exported inscribe outlives a reload without a wallet, "Keep it" keeps it, the commit sent from elsewhere makes the page send the reveal by itself, and once in a block it is "Confirmed" with the number and block stock ord gives it; "Get the amount back": another transaction took the coin of an exported inscribe and set aside too little, a page opened later without a wallet sends that amount to the address that paid, for the fee it named, and the browser forgets the one-time key once that is six blocks deep, not before
 */
import { test, expect, BrowserContext, Locator, Page } from '@playwright/test';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { AMOUNT_BACK_SENT, GET_AMOUNT_BACK, OPEN_INSCRIBE_AMOUNT_LEFT } from 'ordpool-sdk';
import {
  fundCommonSats, getTx, installContextErrorGuard, launchOfflineContext, makeWatchOnlyTestAccount, mineBlocks, regtestServiceUrls, rpc,
  waitForEsploraSync, waitForOrdStockSync, waitForOrdSync, waitForTxConfirmed, waitForUtxoAt,
} from 'ordpool-sdk/e2e';
import { connectWatchOnly, disconnectWallet, WatchOnlyAccount } from './watch-only-page';
import { connectedWalletButton } from './payment-address';
import { pathsNotFound } from './refused-mint';

const FUND_AMOUNT_BTC = 0.001;
const FIXTURE_PATH = path.resolve(__dirname, 'fixtures/inscribe-probe.svg');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let errorGuard: ReturnType<typeof installContextErrorGuard>;
/** What the page asked cat21-ord, with the Accept header it sent. */
let askedCat21Ord: { path: string; accept: string | undefined }[];

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  context = await launchOfflineContext({ name: 'xpub', headless: false, options: { viewport: { width: 1280, height: 900 } } });
  errorGuard = installContextErrorGuard(context);
  askedCat21Ord = [];
  context.on('request', (q) => {
    if (q.url().startsWith(`${regtestServiceUrls().ord}/`)) { askedCat21Ord.push({ path: new URL(q.url()).pathname, accept: q.headers()['accept'] }); }
  });
});

test.afterEach(async () => {
  try {
    errorGuard.assertClean();
  } finally {
    await context.close();
  }
});

const mempool = () => JSON.parse(rpc('getrawmempool')) as string[];
const card = (page: Page, finding: string): Locator => page.locator(`[data-testid="history-card"][data-finding="${finding}"]`);
const tile = (page: Page, finding: string): Locator => page.locator(`[data-testid="history-tile"][data-finding="${finding}"]`);

/** The list at both widths the page is designed for. */
async function shots(page: Page, name: string): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId('wallet-history').screenshot({ path: path.join(RESULTS_DIR, `wallet-history-${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

/** The page with a fresh account whose one coin holds common sats and is in a block. */
async function openFunded(pagePath: string): Promise<{ page: Page; account: WatchOnlyAccount; notFound: string[] }> {
  const account = makeWatchOnlyTestAccount({ seed: new Uint8Array(randomBytes(32)) });
  await fundCommonSats(account.addressAt(0), FUND_AMOUNT_BTC);
  await waitForUtxoAt(account.addressAt(0), Math.round(FUND_AMOUNT_BTC * 1e8));
  const page = await context.newPage();
  const notFound = pathsNotFound(page);
  await page.goto(`${regtestServiceUrls().app}${pagePath}`, { waitUntil: 'domcontentloaded' });
  await connectWatchOnly(page, account);
  return { page, account, notFound };
}

/** Clicks the button and signs the exported transaction outside the browser. */
async function exportAndSign(page: Page, account: WatchOnlyAccount, button: string): Promise<string> {
  await expect(page.getByTestId(button)).toBeEnabled();
  await page.getByTestId(button).click();
  const unsigned = page.getByTestId('psbt-export-unsigned');
  await expect(unsigned).toBeVisible();
  return account.signExportedPsbt((await unsigned.inputValue()).trim());
}

/** One block, seen by every index the list asks. Answers the height. */
async function mineAndIndex(txid: string): Promise<number> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForTxConfirmed(txid);
  await waitForOrdStockSync(tip);
  await waitForOrdSync(tip);
  return tip;
}

async function numberAt(base: string, inscriptionPath: string): Promise<number> {
  const res = await fetch(`${base}${inscriptionPath}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) { throw new Error(`${inscriptionPath} answered ${res.status}`); }
  return ((await res.json()) as { number: number }).number;
}

test('a mint that got lost on its way is found again: Not found, Send again, Confirmed', async () => {
  const { page, account, notFound } = await openFunded('/cat21-mint');
  await page.getByTestId('cat21-fee-rate').fill('1');
  await page.getByTestId('cat21-fee-rate').press('Tab');

  // The mint never reaches the node, and the page cannot know that.
  let lost = '';
  await page.route('**/api/tx', (route) => { lost = route.request().postData() ?? ''; return route.fulfill({ status: 502, body: 'no answer' }); });
  errorGuard.expectBrowserError(/Failed to load resource: the server responded with a status of 502/, 'the send this test leaves unanswered');
  errorGuard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the mint the node does not have');
  const signed = await exportAndSign(page, account, 'mint-cat-button');
  await page.getByTestId('psbt-export-signed').fill(signed);
  await page.getByTestId('psbt-export-submit').click();
  await expect.poll(() => lost).not.toBe('');
  const { txid } = JSON.parse(rpc('decoderawtransaction', lost)) as { txid: string };
  // The page asks the node at once: a mint it does not have is never told as sent.
  await expect(card(page, 'missing')).toHaveAttribute('data-txid', txid);
  await page.unrouteAll();

  // A new page load, the wallet still connected.
  await page.reload();
  await expect(connectedWalletButton(page)).toBeVisible();
  await expect(card(page, 'missing')).toHaveAttribute('data-txid', txid);

  // No wallet: the entry is there because only this browser has the transaction.
  await disconnectWallet(page);
  await expect(card(page, 'missing')).toHaveAttribute('data-txid', txid);
  await expect(card(page, 'missing').getByTestId('history-state')).toHaveText('Not found');
  await expect(card(page, 'missing').getByTestId('history-txid')).toHaveAttribute('title', txid);
  await expect(card(page, 'missing').getByTestId('history-action')).toHaveText('Send again');
  await shots(page, 'mint-not-found');
  expect(mempool()).not.toContain(txid);

  const sent: (string | null)[] = [];
  page.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname === '/api/tx') { sent.push(q.postData()); } });
  await card(page, 'missing').getByTestId('history-action').click();
  await expect.poll(mempool).toContain(txid);
  await expect(card(page, 'missing')).toHaveCount(0);
  expect(sent).toEqual([lost]);

  // The wallet it belongs to sees it wait, then in its block.
  await connectWatchOnly(page, account);
  await expect(tile(page, 'waiting')).toHaveAttribute('data-txid', txid);
  await expect(page.getByTestId('history-asleep')).toBeVisible();
  await shots(page, 'mint-waiting');
  const height = await mineAndIndex(txid);
  await page.reload();
  const number = await numberAt(regtestServiceUrls().ord, `/inscription/${txid}i0`);
  await expect(tile(page, 'confirmed').getByTestId('history-title')).toHaveText(`Cat #${number}`);
  await expect(tile(page, 'confirmed').getByTestId('history-height')).toHaveText(`block ${height}`);
  await expect(tile(page, 'confirmed').getByTestId('history-image')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await expect(page.getByTestId('history-asleep')).toHaveCount(0);
  await shots(page, 'mint-confirmed');
  expect([...new Set(notFound)]).toEqual([`/api/tx/${txid}`]);
  // ord.cat21.space refuses every other header with 406 (--disable-html).
  expect(askedCat21Ord.map((q) => q.path)).toContain('/blockheight');
  expect(askedCat21Ord.filter((q) => q.accept !== 'application/json')).toEqual([]);
});

test('an exported inscribe outlives the page, and its reveal follows a commit sent from elsewhere: Exported, Confirmed', async () => {
  const { page, account, notFound } = await openFunded('/inscribe');
  await page.getByTestId('inscribe-file-input').setInputFiles(FIXTURE_PATH);
  await page.getByTestId('inscribe-fee-rate').fill('1');
  await page.getByTestId('inscribe-fee-rate').press('Tab');
  const signed = await exportAndSign(page, account, 'inscribe-btn');
  errorGuard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookups of the pair the node does not have yet');

  // The page goes before the signed transaction came back, the wallet stays connected.
  await page.reload();
  await expect(connectedWalletButton(page)).toBeVisible();
  await expect(card(page, 'exported')).toBeVisible();
  await disconnectWallet(page);
  const exported = card(page, 'exported');
  await expect(exported.getByTestId('history-state')).toHaveText('Exported');
  await expect(exported.getByTestId('history-title')).toHaveText('inscribe-probe.svg');
  await expect(exported.getByTestId('history-image')).toBeVisible();
  const [commitTxId, revealTxId] = await exported.getByTestId('history-txid').evaluateAll((ids) => ids.map((e) => e.getAttribute('title') ?? ''));
  await shots(page, 'inscribe-exported');
  await exported.getByTestId('history-action').click();
  await expect(exported.getByTestId('history-keep')).toBeFocused();
  await shots(page, 'inscribe-discard');
  await page.keyboard.press('Escape');
  await expect(exported.getByTestId('history-action')).toHaveText('Discard');

  // The person sends the first transaction from their own wallet.
  const { hex, complete } = JSON.parse(rpc('finalizepsbt', signed)) as { hex: string; complete: boolean };
  expect(complete).toBe(true);
  expect(rpc('sendrawtransaction', hex).trim()).toBe(commitTxId);
  await expect.poll(async () => getTx(commitTxId).then((t) => t.txid, () => null), { message: 'rbitcoin has the commit' }).toBe(commitTxId);
  expect(mempool()).not.toContain(revealTxId);
  await page.reload();
  await expect.poll(mempool).toContain(revealTxId);
  await expect(card(page, 'exported')).toHaveCount(0);

  const height = await mineAndIndex(revealTxId);
  await page.reload();
  await connectWatchOnly(page, account);
  const number = await numberAt(regtestServiceUrls().ordStock, `/inscription/${revealTxId}i0`);
  await expect(tile(page, 'confirmed').getByTestId('history-title')).toHaveText(`Inscription #${number}`);
  await expect(tile(page, 'confirmed').getByTestId('history-height')).toHaveText(`block ${height}`);
  await expect(tile(page, 'confirmed').getByTestId('history-image')).toBeVisible();
  await expect(tile(page, 'confirmed').getByTestId('history-txid')).toHaveAttribute('href', new RegExp(`/tx/${revealTxId}$`));
  await shots(page, 'inscribe-confirmed');
  expect(new Set(notFound)).toEqual(new Set([`/api/tx/${commitTxId}`, `/api/tx/${revealTxId}`]));
});

/** The same coin to the same places, with `less` sats fewer in the first output, which the inscription would have been made from. No cat: `nLockTime` is 0. */
function payingLess(unsigned: string, less: bigint): string {
  const from = btc.Transaction.fromPSBT(base64.decode(unsigned));
  const tx = new btc.Transaction();
  for (let i = 0; i < from.inputsLength; i++) { tx.addInput(from.getInput(i)); }
  for (let i = 0; i < from.outputsLength; i++) {
    const { script, amount } = from.getOutput(i);
    if (!script || amount === undefined) { throw new Error('an output without a script or an amount'); }
    tx.addOutput({ script, amount: i === 0 ? amount - less : amount });
  }
  return base64.encode(tx.toPSBT());
}

test('an inscribe whose coin another transaction took: a page opened later, without a wallet, gets the amount back', async () => {
  const { page, account, notFound } = await openFunded('/inscribe');
  await page.getByTestId('inscribe-file-input').setInputFiles(FIXTURE_PATH);
  await page.getByTestId('inscribe-fee-rate').fill('5');
  await page.getByTestId('inscribe-fee-rate').press('Tab');
  await expect(page.getByTestId('inscribe-btn')).toBeEnabled();
  await page.getByTestId('inscribe-btn').click();
  const unsigned = page.getByTestId('psbt-export-unsigned');
  await expect(unsigned).toBeVisible();
  const signed = account.signExportedPsbt(payingLess((await unsigned.inputValue()).trim(), BigInt(100)));
  errorGuard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookups of the pair the node never had');
  const storedKeys = () => page.evaluate(() => (JSON.parse(localStorage.getItem('ordpool-wallet-history-regtest') ?? '[]') as { oneTimeKey?: string }[]).map((e) => e.oneTimeKey?.length));
  expect(await storedKeys()).toEqual([64]);
  const pair = await page.evaluate(() => (JSON.parse(localStorage.getItem('ordpool-wallet-history-regtest') ?? '[]') as { commit: { txid: string }; reveal: { txid: string } }[]).flatMap((e) => [e.commit.txid, e.reveal.txid]));

  const { hex, complete } = JSON.parse(rpc('finalizepsbt', signed)) as { hex: string; complete: boolean };
  expect(complete).toBe(true);
  const other = rpc('sendrawtransaction', hex).trim();
  await mineAndIndex(other);
  await page.reload();
  await disconnectWallet(page);
  await page.goto(`${regtestServiceUrls().app}/cat21-mint`, { waitUntil: 'domcontentloaded' });

  await expect(page.getByTestId('open-send-sentence')).toHaveText(OPEN_INSCRIBE_AMOUNT_LEFT);
  await page.getByTestId('amount-back-fee-rate').fill('1');
  const button = page.getByTestId('amount-back-button');
  await expect(button).toHaveText(GET_AMOUNT_BACK);
  await expect(button).toBeEnabled();
  await expect(page.getByTestId('amount-back-address')).toHaveAttribute('title', account.addressAt(0));
  const satsIn = async (id: string) => Number((await page.getByTestId(id).innerText()).split('sats')[0].replace(/\D/g, ''));
  const [amount, fee] = [await satsIn('amount-back-amount'), await satsIn('amount-back-fee')];
  const { vout } = JSON.parse(rpc('getrawtransaction', other, 'true')) as { vout: { value: number }[] };
  expect(amount + fee).toBe(Math.round(vout[0].value * 1e8));
  await page.getByTestId('open-send').screenshot({ path: path.join(RESULTS_DIR, 'wallet-history-amount-offered-1280.png') });
  await button.click();
  await expect(page.getByTestId('open-send-sentence')).toHaveText(AMOUNT_BACK_SENT);

  const back = (await page.getByTestId('open-send-txid').getAttribute('title')) ?? '';
  const entry = JSON.parse(rpc('getmempoolentry', back)) as { vsize: number; fees: { base: number } };
  expect(Math.round(entry.fees.base * 1e8)).toBe(fee);
  expect(fee).toBe(entry.vsize);
  await mineAndIndex(back);
  expect(await waitForUtxoAt(account.addressAt(0), amount)).toMatchObject({ txid: back, vout: 0 });

  // In a block it needs nobody any more, so only the list of past ones tells it. Up to six blocks it can still be undone, so the key stays.
  await waitForEsploraSync(mineBlocks(4));
  await page.goto(`${regtestServiceUrls().app}/inscribe`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('history-card')).toHaveAttribute('data-txid', pair[0]);
  await expect(page.getByTestId('open-send')).toHaveCount(0);
  await shots(page, 'amount-in-a-block');
  expect(await storedKeys()).toEqual([64]);
  await waitForEsploraSync(mineBlocks(1));
  await page.reload();
  await expect.poll(storedKeys).toEqual([]);
  await expect(page.getByTestId('history-card')).toHaveCount(0);
  // The pair of the inscribe is all the node was asked for in vain.
  expect(notFound.filter((p) => !pair.some((txid) => p.startsWith(`/api/tx/${txid}`)))).toEqual([]);
});
