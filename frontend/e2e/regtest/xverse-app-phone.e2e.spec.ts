/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + rbitcoin (SDK consumer-environment), cat21-ord, ord-stock, Chromium with the screen, touch and user agent of an Android phone and of an iPhone, the signatures
 * Faked:  Xverse's in-app browser -> createXverseAppWallet (ordpool-sdk), a replica of the provider the app puts on a page, signing with fresh regtest keys; ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-esplora-stub.mjs stands in for both (/api/* proxied to rbitcoin)
 * Proves: on a phone "Open in Xverse" on /cat21-mint and /inscribe carries exactly the page the person is on, and there the wallet connects and the mint and the inscription are signed, sent and confirmed; a declined connect and a declined signature each show their sentence, nothing is sent, and the second attempt goes through. Not proven: that the real app accepts the link, and Safari's own engine
 */
import { test, expect, Browser, BrowserContext, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  createXverseAppWallet, fundCommonSats, getTx, installContextErrorGuard, launchOfflineBrowser, mineBlocks, openInXverseApp,
  phoneContextOptions, regtestServiceUrls, waitForEsploraSync, waitForTxConfirmed, waitForUtxoAt,
} from 'ordpool-sdk/e2e';
import { Cat21ParserService, InscriptionParserService } from 'ordpool-parser';
import { connectedWalletButton } from './payment-address';

const FUND_AMOUNT_BTC = 0.001;
const FIXTURE_PATH = path.resolve(__dirname, 'fixtures/inscribe-probe.svg');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');
const HEX_TXID = /^[0-9a-f]{64}$/;

let browser: Browser;
/** What a test opened; each guard watches its context from before the first page. */
let contexts: BrowserContext[] = [];
let guards: ReturnType<typeof installContextErrorGuard>[] = [];

test.beforeAll(async () => {
  browser = await launchOfflineBrowser({ name: 'xverse-app', headless: false });
});

test.afterAll(async () => {
  await browser?.close();
});

test.afterEach(async () => {
  try {
    guards.forEach((guard) => guard.assertClean());
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
    contexts = [];
    guards = [];
  }
});

async function openConnectDialog(page: Page): Promise<void> {
  await page.getByTestId('connect-wallet-trigger').first().click();
  await expect(page.locator('ngb-modal-window.show')).toBeVisible();
}

/**
 * From the phone's browser into the app: a funded wallet, the page at
 * `pagePath` without any wallet, its "Open in Xverse" link, and the same page
 * in the app with the connect dialog open. `sent` collects every transaction
 * the page in the app posts.
 */
async function intoTheApp(device: 'android' | 'iphone', pagePath: string) {
  const wallet = createXverseAppWallet();
  await fundCommonSats(wallet.paymentAddress, FUND_AMOUNT_BTC);
  await waitForUtxoAt(wallet.paymentAddress, Math.round(FUND_AMOUNT_BTC * 1e8));

  const phone = await browser.newContext(phoneContextOptions(device));
  contexts.push(phone);
  guards.push(installContextErrorGuard(phone));
  const own = await phone.newPage();
  const address = `${regtestServiceUrls().app}${pagePath}`;
  await own.goto(address);
  await openConnectDialog(own);
  const link = own.getByTestId('wallet-openinapp-xverse');
  await expect(link).toHaveText('Open in Xverse');
  await own.screenshot({ animations: 'disabled', path: path.join(RESULTS_DIR, `xverse-app-${device}${pagePath.replace('/', '-')}-link.png`) });

  const { context, page, errors } = await openInXverseApp(link, { browser, wallet, expectedUrl: address, device });
  contexts.push(context);
  guards.push(errors);
  const sent: string[] = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && /^\/api\/(tx|txs\/package)$/.test(new URL(q.url()).pathname)) { sent.push(q.postData() ?? ''); }
  });
  await openConnectDialog(page);
  return { wallet, page, errors, sent };
}

async function connect(page: Page): Promise<void> {
  await page.getByTestId('wallet-connect-xverse').click();
  await expect(connectedWalletButton(page)).toBeVisible();
}

async function confirmed(txid: string) {
  await waitForEsploraSync(mineBlocks(1));
  return waitForTxConfirmed(txid);
}

/** The two actions this site offers to Xverse: how each is filled in, and what is on chain afterwards. */
const ACTIONS = {
  '/cat21-mint': {
    button: 'mint-cat-button', error: 'mint-error', success: 'mint-success',
    async fill(page: Page): Promise<void> {
      await page.getByTestId('cat21-fee-rate').fill('1');
      await page.getByTestId('cat21-fee-rate').press('Tab');
    },
    async proveOnChain(page: Page, ordinalsAddress: string): Promise<void> {
      const href = await page.getByTestId('mint-success').locator('a').first().getAttribute('href');
      const txid = href?.match(/\/tx\/([0-9a-f]{64})/)?.[1] ?? '';
      expect(txid).toMatch(HEX_TXID);
      const tx = await confirmed(txid);
      expect(tx.locktime).toBe(21);
      expect(tx.vout[0]).toMatchObject({ value: 546, scriptpubkey_address: ordinalsAddress });
      expect(Cat21ParserService.parse(tx)?.transactionId).toBe(txid);
    },
  },
  '/inscribe': {
    button: 'inscribe-btn', error: 'inscribe-error-message', success: 'inscribe-success',
    async fill(page: Page): Promise<void> {
      await page.setInputFiles('[data-testid="inscribe-file-input"]', FIXTURE_PATH);
      await expect(page.getByTestId('inscribe-detected-type')).toHaveText('image/svg+xml');
      await page.getByTestId('inscribe-fee-rate').fill('1');
      await page.getByTestId('inscribe-fee-rate').press('Tab');
    },
    async proveOnChain(page: Page, ordinalsAddress: string): Promise<void> {
      const revealTxid = (await page.getByTestId('inscribe-reveal-txid').getAttribute('title')) ?? '';
      expect(revealTxid).toMatch(HEX_TXID);
      const tx = await confirmed(revealTxid);
      expect(tx.vout[0]).toMatchObject({ scriptpubkey_address: ordinalsAddress });
      const { vin } = (await getTx(revealTxid)) as unknown as { vin: { witness: string[] }[] };
      const [inscription] = InscriptionParserService.parse({ txid: revealTxid, vin: [{ witness: vin[0].witness }] });
      expect(inscription.contentType).toBe('image/svg+xml');
      expect(Buffer.from(await inscription.getData(), 'base64').equals(fs.readFileSync(FIXTURE_PATH))).toBe(true);
    },
  },
} as const;

for (const device of ['android', 'iphone'] as const) {
  for (const pagePath of ['/cat21-mint', '/inscribe'] as const) {
    const action = ACTIONS[pagePath];

    test(`${device} ${pagePath}: from "Open in Xverse" to a confirmed transaction`, async () => {
      const { wallet, page, sent } = await intoTheApp(device, pagePath);
      await connect(page);
      await action.fill(page);
      await expect(page.getByTestId(action.button)).toBeEnabled();
      expect(sent).toEqual([]);
      await page.getByTestId(action.button).click();
      await expect(page.getByTestId(action.success)).toBeVisible();
      await page.screenshot({ path: path.join(RESULTS_DIR, `xverse-app-${device}${pagePath.replace('/', '-')}-done.png`) });
      await action.proveOnChain(page, wallet.ordinalsAddress);
    });

    test(`${device} ${pagePath}: declined in the app, then approved`, async () => {
      const { wallet, page, errors, sent } = await intoTheApp(device, pagePath);

      errors.expectBrowserError(/^\[console\.error\] \[Connect\] Error during address request cancel$/, 'the test declines the connect in the app');
      wallet.decline('connect');
      await page.getByTestId('wallet-connect-xverse').click();
      await expect(page.getByTestId('wallet-connect-error')).toHaveText('You declined the connection in your wallet.');
      await connect(page);

      await action.fill(page);
      errors.expectBrowserError(/^\[console\.error\] \[Connect\] Error during sign transaction request cancel$/, 'the test declines the signature in the app');
      wallet.decline('transaction');
      await page.getByTestId(action.button).click();
      await expect(page.getByTestId(action.error)).toHaveText('The signature was declined in the wallet. Nothing was sent.');
      await page.screenshot({ path: path.join(RESULTS_DIR, `xverse-app-${device}${pagePath.replace('/', '-')}-declined.png`) });
      expect(sent).toEqual([]);

      await expect(page.getByTestId(action.button)).toBeEnabled();
      await page.getByTestId(action.button).click();
      await expect(page.getByTestId(action.success)).toBeVisible();
      expect(sent.length).toBeGreaterThan(0);
      await action.proveOnChain(page, wallet.ordinalsAddress);
    });
  }
}
