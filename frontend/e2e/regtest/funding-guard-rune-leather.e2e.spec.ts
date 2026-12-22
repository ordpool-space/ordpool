/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock with --index-runes, a rune etched by ord itself (seedRuneCoin, divisibility 2), Leather 6.102.0 (.crx, onboarded by onboardLeather)
 * Faked:  ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs); Leather's vendor backends (mempool.space reads, leather.io, hiro.so, price feeds, telemetry) -> installLeatherOfflineRoutes (ordpool-sdk, captured)
 * Proves: a coin carrying a real rune is named with the amount of that rune on that coin, exactly as the SDK words it, in the notice box and on its coin card
 */
/* eslint-disable no-console */
import { coinAssetLines } from 'ordpool-sdk';
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  seedRuneCoin,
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

/**
 * E2E (regtest): the rune line of the notice box and of the coin card
 * (HQ FORM-CONCEPT.md: every rune line shows how much of that rune sits on
 * that coin). Runs on the inscribe-dirty-matrix lane right after
 * funding-guard-notice-leather, on the same Leather payment address, which
 * then holds that spec's 10 000-sat inscribed coin and nothing clean. This
 * spec adds a 5 000-sat coin carrying a real rune (divisibility 2): the
 * smallest covering coin, so the mint's recommendation, and on a
 * separate-address wallet with no clean coin an asset-notice that names it.
 *
 * The expected line is the SDK's own coinAssetLines for the balance ord
 * reports on that coin, so the check is that ordpool.space hands the scan's
 * rune balance through to the card and the notice and renders it verbatim.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FRONTEND_URL = regtestServiceUrls().app;
const MINT_PATH = '/cat21-mint';

// Covering (the mint needs well under it at 1 sat/vB), below the 10 000-sat
// inscribed coin the notice spec leaves, and <= AUTO_SCAN_MAX_VALUE_SAT, so it
// is auto-scanned and is the coin the mint would spend.
const RUNE_COIN_SATS = 5_000;

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.LEATHER_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/leather');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let extensionId: string;

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `funding-guard-rune-leather-${name}.png`),
    fullPage: true,
  });
}

// Leather's connect approval is the get-addresses popup; click its stable
// testid (lifted verbatim from the proven inscribe-mint-leather spec, whose
// generic text/role match was NOT reliable for this button).
/** The wallet's connect popup, recognised by its approve control. */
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

  const workingDir = path.resolve(RESULTS_DIR, `leather-rune-user-data-dir-${process.pid}-${Date.now()}`);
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

test('a coin carrying a real rune: the notice and the card name the rune with its amount on that coin (leather, real ord)', async () => {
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
  console.log(`[rune-leather] payment=${paymentAddress}`);

  // ─── Seed a real rune onto a 5 000-sat coin at the payment address ──────
  const rune = await seedRuneCoin({ address: paymentAddress, valueSats: RUNE_COIN_SATS });
  const runeOutpoint = `${rune.txid}:${rune.vout}`;
  console.log(`[rune-leather] rune coin ${runeOutpoint} ${rune.runeName} amount=${rune.amount} div=${rune.divisibility}`);
  expect(rune.divisibility).toBeGreaterThan(0);

  // ─── Premise: no clean coin at the address; the rune coin is the smallest ─
  const pool = await getUtxos(paymentAddress);
  expect(pool.some((u) => `${u.txid}:${u.vout}` === runeOutpoint)).toBe(true);
  expect(Math.min(...pool.map((u) => u.value)), `the rune coin must be the smallest coin, pool ${JSON.stringify(pool.map((u) => u.value))}`).toBe(RUNE_COIN_SATS);

  // The line the SDK words for exactly this balance.
  const [expectedLine] = coinAssetLines({
    inscriptionIds: [], runeNames: [rune.runeName], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
    runeBalances: { [rune.runeName]: { amount: String(rune.amount), divisibility: rune.divisibility, symbol: rune.symbol } },
  });
  console.log(`[rune-leather] expected line: ${expectedLine.text}`);
  expect(expectedLine.text.replace(/\s+/g, ' ').startsWith(`Rune ${rune.runeName} `)).toBe(true);

  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveLeatherConnect(knownPagesBeforeReload, { reloadedPage: page });
  await page.bringToFront();
  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]').first();
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');

  // ─── The notice box names the rune with its amount ───────────────────
  const notice = page.getByTestId('funding-asset-notice');
  await expect(notice).toBeVisible();
  await expect(notice.getByTestId('funding-notice-assets').locator('li')).toHaveText([expectedLine.text]);
  await shot(page, '01-notice');

  // ─── The coin card names it the same way ─────────────────────────────
  await openCoinList(page);
  const card = coinCard(page, runeOutpoint);
  await expect(card).toHaveAttribute('data-bucket', 'assets');
  await expect(card.getByTestId('utxo-row-assets')).toHaveText(expectedLine.text);
  await shot(page, '02-card');
});
