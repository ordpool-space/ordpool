/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest, and the content scan's rare palindromes switched 'on'), served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock with --index-sats, a coin holding a real rare palindrome sat (seedPalindromeCoin, ordpool-sdk 55cbcd3), Leather 6.102.0 (.crx, onboarded by onboardLeather)
 * Faked:  ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs); Leather's vendor backends -> installLeatherOfflineRoutes (ordpool-sdk, captured)
 * Proves: with the rare palindrome check on, a coin that opens on a real palindrome sat, picked by hand, gets the SDK's info line for that sat before the button (the new cat lands on it at the wallet's own address), the notice does not name it, no checkbox asks, and its coin card names it, linked to that sat's page
 */
/* eslint-disable no-console */
import { test, expect, BrowserContext, Locator, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  seedPalindromeCoin,
  getUtxos,
  rpc,
  waitForApprovalPopup,
  onboardLeather,
  raceApprovalPopup,
  approvalGate,
  clickApprovalAndRequireClose,
  installContextErrorGuard,
  launchWalletContext,
  installLeatherOfflineRoutes,
  regtestServiceUrls,
} from 'ordpool-sdk/e2e';
import { connectedWalletButton, readPaymentAddress } from './payment-address';
import { coinCard, openCoinList } from './coin-list';
import { rareSatsAt } from './landing-rare';

/**
 * E2E (regtest): the rare palindrome line (ordpool-sdk 5857c66). Mainnet always
 * runs the palindrome check; a regtest build runs it off so seeded coins stay
 * clean, and this lane rebuilds the app with it on for this cell only, as the
 * last cell of the inscribe-dirty-matrix lane.
 *
 * It runs on the Leather payment address the notice and rune cells leave
 * holding a 10 000-sat inscribed coin and a 5 000-sat rune coin, and adds a
 * 300 000-sat coin holding a real palindrome sat (the size the SDK's own seed
 * spec uses: a smaller coin from an early block can hold none). The person
 * picks that coin in the coin list. The seed starts the coin on its
 * palindrome sat, so that sat is the one the new cat goes onto, at the
 * wallet's own ordinals address: an info line, not a notice item.
 *
 * The sat the seed reports is checked for its link, not for being the first
 * line: on early blocks the SDK names the same sat a second time as a
 * paliblock, and either line names the coin's palindrome.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FRONTEND_URL = regtestServiceUrls().app;
const MINT_PATH = '/cat21-mint';

// The size the SDK's seed spec proves to hold a palindrome (seed-palindrome.spec.ts).
const PALINDROME_COIN_SATS = 300_000;

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.LEATHER_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/leather');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let extensionId: string;

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `funding-guard-palindrome-leather-${name}.png`),
    fullPage: true,
  });
}

/** The wallet's connect popup, recognised by its approve control (as in funding-guard-rune-leather). */
const connectApproval = approvalGate({
  url: /^chrome-extension:\/\//,
  control: (p) => p.getByTestId('get-addresses-approve-button'),
});

/**
 * Approve the wallet's connect popup. With `reloadedPage`, the app restores the
 * wallet from storage after a reload and shows it as connected without asking
 * the wallet, so the popup is approved only if the wallet opens one anyway.
 */
async function approveLeatherConnect(knownPages: Set<Page>, opts: { reloadedPage?: Page } = {}): Promise<void> {
  const search = { context, knownPages, isApproval: connectApproval };
  let popup: Page;
  if (opts.reloadedPage) {
    const race = await raceApprovalPopup({ ...search, noPopupState: connectedWalletButton(opts.reloadedPage) });
    if (race.outcome === 'no-popup') return;
    popup = race.page;
  } else {
    popup = await waitForApprovalPopup(search);
  }
  await clickApprovalAndRequireClose(popup.getByTestId('get-addresses-approve-button'), popup, { label: 'Leather connect popup' });
}

/** The line in `lines` that links the sat page of `sat`, with its text. */
async function satLine(lines: Locator, sat: number): Promise<string> {
  const link = lines.locator(`a[href$="/sat/${sat}"]`).first();
  await expect(link).toBeVisible();
  return (await link.innerText()).replace(/\s+/g, ' ').trim();
}

// Fails the test on any console.error or uncaught exception of an app page;
// wallet-extension pages are outside the guard (installContextErrorGuard).
let errorGuard: ReturnType<typeof installContextErrorGuard> | undefined;

test.afterEach(() => {
  if (!errorGuard) throw new Error('browser-error guard was never installed');
  errorGuard.assertClean();
});

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Leather extension not unpacked at ${EXT_PATH}.`);
  }
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). bootstrap should have mined past maturity.`);
  }

  const workingDir = path.resolve(RESULTS_DIR, `leather-palindrome-user-data-dir-${process.pid}-${Date.now()}`);
  fs.mkdirSync(workingDir, { recursive: true });

  context = await launchWalletContext({
    wallet: 'leather',
    extensionPath: EXT_PATH,
    userDataDir: workingDir,
  });
  await installLeatherOfflineRoutes(context);
  errorGuard = installContextErrorGuard(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  const primer = await context.newPage();
  await onboardLeather(primer, extensionId);
  await primer.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('a coin holding a real palindrome sat: the notice and the card name it, linked to its sat, before the button (leather, real ord, palindromes on)', async () => {
  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  const connectTrigger = page.getByTestId('connect-wallet-trigger').first();
  await expect(connectTrigger).toBeVisible();
  const knownPagesBeforeConnect = new Set(context.pages());
  await connectTrigger.click();
  await page.getByTestId('wallet-connect-leather').click();
  await approveLeatherConnect(knownPagesBeforeConnect);
  await page.bringToFront();

  const paymentAddress = await readPaymentAddress(page);
  console.log(`[palindrome-leather] payment=${paymentAddress}`);

  // ─── Seed a coin holding a real palindrome sat at the payment address ───
  const pal = await seedPalindromeCoin({ address: paymentAddress, valueSats: PALINDROME_COIN_SATS });
  const palOutpoint = `${pal.txid}:${pal.vout}`;
  console.log(`[palindrome-leather] palindrome coin ${palOutpoint} sat=${pal.sat}`);

  // ─── Premise: the seeded coin is at the address ─────────────────────────
  const pool = await getUtxos(paymentAddress);
  expect(pool.some((u) => `${u.txid}:${u.vout}` === palOutpoint)).toBe(true);

  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveLeatherConnect(knownPagesBeforeReload, { reloadedPage: page });
  await page.bringToFront();
  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]').first();
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');

  // ─── Pick the palindrome coin by hand ─────────────────────────────────
  await openCoinList(page);
  const card = coinCard(page, palOutpoint);
  await card.getByTestId('utxo-row-pick').click();

  // ─── The palindrome sat is the landing sat: one info line, out of the notice ─
  // The seeded coin opens on its palindrome sat, the sat the new cat goes onto,
  // and that sat goes to the wallet's own ordinals address. The SDK says so in
  // one info line, every rare sat the scan names there read from the index;
  // the notice does not name that sat, and no checkbox asks.
  // The scan names a sat once per palindrome form, and ordpool-sdk 6944f74d
  // joins those entries with " and ", so a sat with two forms reads twice in
  // the line. This expectation pins that output deliberately; the next SDK
  // range names one sat once with its forms in parentheses, and this line
  // changes with that pin.
  const landing = await rareSatsAt(palOutpoint, 0, 'on');
  console.log(`[palindrome-leather] landing sat: ${JSON.stringify(landing)}`);
  expect(landing.length, 'premise: the seeded coin opens on its palindrome sat').toBeGreaterThan(0);
  const info = page.getByTestId('mint-landing-info-line');
  await expect(info).toHaveText([`The new cat is minted on ${landing.join(' and ')}. The rare sat is not lost: it stays yours and now carries the new cat.`]);
  await expect(page.locator(`[data-testid="funding-asset-notice"] a[href$="/sat/${pal.sat}"]`)).toHaveCount(0);
  await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(0);
  const mintButton = page.getByTestId('mint-cat-button');
  await expect(mintButton).toBeEnabled();
  expect(await info.first().evaluate((line, button) => Boolean(line.compareDocumentPosition(button as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await mintButton.elementHandle())).toBe(true);
  await shot(page, '01-info');

  // ─── The coin card names it the same way ─────────────────────────────
  await openCoinList(page);
  await expect(card).toHaveAttribute('data-bucket', 'assets');
  const cardLine = await satLine(card, pal.sat);
  console.log(`[palindrome-leather] card line: ${cardLine}`);
  expect(cardLine).toMatch(new RegExp(`^Rare sat: .*palindrome ${pal.sat}$`));
  await shot(page, '02-card');
});
