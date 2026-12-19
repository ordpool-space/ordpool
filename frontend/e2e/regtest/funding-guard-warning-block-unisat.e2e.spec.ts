/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock, Unisat 1.7.15 (.crx, onboarded by onboardUnisat)
 * Faked:  Unisat's wallet API -> installUnisatOfflineRoutes (ordpool-sdk, captured); ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs)
 * Proves: on a one-address wallet with a dirty-only pool whose coin carries an inscription away from the landing sat the warning shows, Mint stays disabled, nothing is broadcast, and the open coin list names the inscription on the best-fit card; a sub-floor coin renders as "Can’t be picked: too small at N sat/vB.". A coin whose only inscription sits on the landing sat, where it stays at the wallet's one address under the new cat, is taken without a block: one info line, no warning, no notice, Mint enabled
 */
/* eslint-disable no-console */
import { shortenIdentifier } from 'ordpool-sdk';
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  seedInscribedCoin,
  fundCommonSats,
  rpc,
  waitForApprovalPopup,
  onboardUnisat,
  raceApprovalPopup,
  approvalGate,
  clickApprovalAndRequireClose,
  installContextErrorGuard,
  installUnisatOfflineRoutes,
  launchWalletContext,
  regtestServiceUrls,
} from 'ordpool-sdk/e2e';
import { connectedWalletButton, readPaymentAddress } from './payment-address';
import { coinCard, openCoinList } from './coin-list';
import { rareSatAt } from './landing-rare';

// A CLEAN coin sized at exactly the CAT-21 postage: it can cover the 546-sat cat
// output but leaves ZERO for the miner fee, so the mint requirement (postage +
// a strictly-positive fee) always exceeds it — it stays below the feasibility
// floor for ANY fee rate or vsize, never becoming a covering option. This is the
// show-the-row "Can’t be picked: too small at N sat/vB." card, seeded so it appears in the
// coin-list screenshot this spec already captures. 0.00000546 BTC = 546 sats,
// above the p2wpkh dust floor so it relays as a standalone output.
const SUB_FLOOR_COIN_BTC = 0.00000546;

/**
 * E2E (regtest) — the ONE-ADDRESS WARNING + under-block proof, and the family's
 * one-address funding-panel screenshot.
 *
 * The Xverse funding-guard spec proves the guard NAMES an inscribed coin; this
 * proves the other half of the funding-safety rule: on a wallet that keeps ONE
 * address for everything (payment === ordinals), a dirty-only funding pool is a
 * WARNING that BLOCKS. Unisat is that wallet (its connector reports a single
 * address, so `isOneAddressWallet` holds and the SDK returns `expert-required`,
 * not `asset-notice`).
 *
 * The setup is funding-guard's: the ONLY funding candidate on the payment
 * address is a real inscription-bearing UTXO (`seedInscribedCoin`, 100 000 sat so
 * it is a covering candidate the scan actually considers), its inscription half
 * way into the coin (`inscriptionAt`), away from the sat the new cat goes
 * onto: the SDK blocks a one-address wallet for anything elsewhere on the
 * coin (ordpool-sdk 56ab0d89). The stock ord
 * reports its inscription; cat21-ord its cats; the funding-safety scan
 * reads both and classifies the coin unsafe. On a one-address wallet that
 * produces `expert-required`, so:
 *   - the Mint button is DISABLED (the block: the user must decide in the
 *     coin list; nothing can be broadcast until they do),
 *   - the WARNING box is shown (naming the assets), and
 *   - the coin list is open by itself, the blocking coin marked "Best fit, not
 *     picked".
 *
 * THE SCREENSHOT: the warning, the disabled CTA and the coin list in one
 * viewport. Caveat: this is ordpool's /cat21-mint layout, not cat21.space's.
 *
 * THE UNDER-BLOCK PROOF (same run): the CTA is disabled AND no success alert
 * ever appears: nothing is broadcast because the user cannot proceed. The
 * coin list proves the blocking coin is genuinely the dirty one (its card in
 * the `assets` bucket, the inscription named by id), so the block is a real
 * asset refusal, not an incidental disable.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FRONTEND_URL = regtestServiceUrls().app;
const MINT_PATH = '/cat21-mint';

// A covering candidate for a mint (546 sats of postage plus the fee; the
// regtest mint measures 153 vB, run 50497837850: fee 1530 at 10 sat/vB), so
// the funding-safety scan considers it and the guard is genuinely asked. seedInscribedCoin's inscriptionAt moves the inscription
// behind plain sats with one fixed 1 000 000-sat fee coin, so the coin must
// stay well below that plus the offset.
const INSCRIBED_POSTAGE_SATS = 100_000;

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.UNISAT_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/unisat');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let extensionId: string;

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string, fullPage = true): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `funding-guard-warning-block-unisat-${name}.png`),
    fullPage,
  });
}

// Unisat renders its connect approval at notification.html#/approval.
/** The wallet's connect popup, recognised by its approve control. */
const connectApproval = approvalGate({
  url: /notification\.html#\/approval/,
  control: (p) => p.getByText(/^Connect$/).first(),
});

/**
 * Approve the wallet's connect popup. With `reloadedPage`, the app restores the
 * wallet from storage after a reload and shows it as connected without asking
 * the wallet, so the popup is approved only if the wallet opens one anyway.
 */
async function approveUnisatConnect(knownPages: Set<Page>, opts: { reloadedPage?: Page } = {}): Promise<void> {
  const search = { context, knownPages, isApproval: connectApproval };
  let popup: Page;
  if (opts.reloadedPage) {
    const race = await raceApprovalPopup({ ...search, noPopupState: connectedWalletButton(opts.reloadedPage) });
    if (race.outcome === 'no-popup') return;
    popup = race.page;
  } else {
    popup = await waitForApprovalPopup(search);
  }
  await clickApprovalAndRequireClose(popup.getByText(/^Connect$/).first(), popup, { label: 'Unisat connect popup' });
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
    throw new Error(`Unisat extension not unpacked at ${EXT_PATH}.`);
  }
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). bootstrap should have mined past maturity.`);
  }

  const workingDir = path.resolve(RESULTS_DIR, `unisat-warning-block-user-data-dir-${process.pid}-${Date.now()}`);
  fs.mkdirSync(workingDir, { recursive: true });

  context = await launchWalletContext({
    wallet: 'unisat',
    extensionPath: EXT_PATH,
    userDataDir: workingDir,
  });
  await installUnisatOfflineRoutes(context);
  errorGuard = installContextErrorGuard(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  const primer = await context.newPage();
  await onboardUnisat(primer, extensionId);
  await primer.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('one-address wallet: a dirty-only pool WARNS and BLOCKS the mint (unisat, real ord)', async () => {
  // ─── 1. Open /cat21-mint, connect Unisat (one address for everything) ──
  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  const connectTrigger = page.getByTestId('connect-wallet-trigger').first();
  await expect(connectTrigger).toBeVisible();

  const knownPagesBeforeConnect = new Set(context.pages());
  await connectTrigger.click();
  await page.getByTestId('wallet-connect-unisat').click();
  await approveUnisatConnect(knownPagesBeforeConnect);
  await page.bringToFront();

  const paymentAddress = await readPaymentAddress(page);
  console.log(`[warning-block-unisat] payment=${paymentAddress}`);
  expect(paymentAddress).toMatch(/^bcrt1[qp]|^2/);

  // ─── 2. Seed a REAL inscribed coin as the ONLY funding candidate ──────
  // seedInscribedCoin inscribes through the regtest ord wallet, sends the
  // inscription-bearing output here, mines, and blocks until the stock ord
  // reports it under /output.inscriptions, so this spec cannot silently run
  // against a clean coin. No clean coin is ever funded, so the dirty coin is
  // the only covering candidate.
  const inscribed = await seedInscribedCoin({
    address: paymentAddress,
    valueSats: INSCRIBED_POSTAGE_SATS,
    inscriptionAt: INSCRIBED_POSTAGE_SATS / 2,
  });
  const inscribedOutpoint = `${inscribed.txid}:${inscribed.vout}`;
  console.log(`[warning-block-unisat] inscribed coin ${inscribedOutpoint} value=${inscribed.value} id=${inscribed.inscriptionId} on ${inscribed.satpoint}`);
  expect(inscribed.value).toBe(INSCRIBED_POSTAGE_SATS);
  expect(inscribed.satpoint).toBe(`${inscribedOutpoint}:${INSCRIBED_POSTAGE_SATS / 2}`);

  // ─── 2b. Seed a CLEAN sub-floor coin so the show-the-row unavailable state
  // is exercised + captured. It doesn't cover (below the feasibility floor), so
  // the ONLY covering coin is still the dirty one and the block premise holds;
  // it renders as the dimmed "Can’t be picked: too small at N sat/vB." card in the coin list.
  await fundCommonSats(paymentAddress, SUB_FLOOR_COIN_BTC);
  console.log(`[warning-block-unisat] seeded clean sub-floor coin ${Math.round(SUB_FLOOR_COIN_BTC * 1e8)} sat`);

  // ─── 3. Reload so the orchestrator re-fetches UTXOs and scans ─────────
  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveUnisatConnect(knownPagesBeforeReload, { reloadedPage: page });
  await page.bringToFront();

  // Pin a fee so the recommendation resolves against a concrete requirement.
  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]');
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');

  // ─── 4. THE WARNING + BLOCK ──────────────────────────────────────────
  // On a one-address wallet the dirty-only pool is `expert-required`: the SDK
  // returns the block, the component's fundingCta maps it to `warning`, so the
  // warning box shows (cause named-assets) and the Mint button is disabled.
  const warningAlert = page.getByTestId('funding-warning');
  await expect(warningAlert).toBeVisible();
  await expect(warningAlert).toHaveAttribute('data-cause', 'named-assets');
  await expect(warningAlert).toContainText('This payment uses a coin that carries assets');

  const mintButton = page.getByTestId('mint-cat-button');
  await expect(mintButton).toBeVisible();
  await expect(mintButton).toBeDisabled();

  // The coin list opens by itself on this verdict, so the person can pick.
  await expect(page.getByTestId('coin-list')).toBeVisible();

  // THE SCREENSHOT: warning + disabled CTA + the open coin list.
  // Scroll the disabled button into view so the viewport frames it together with
  // the warning above it, then capture the viewport (not fullPage) to honour the
  // "same viewport" requirement.
  await mintButton.scrollIntoViewIfNeeded();
  await expect(warningAlert).toBeInViewport();
  await expect(mintButton).toBeInViewport();
  await shot(page, '01-warning-block-viewport', false);
  await shot(page, '02-warning-block-fullpage', true);

  // ─── 5. UNDER-BLOCK PROOF: nothing was or can be broadcast ────────────
  // The CTA is disabled, so the user cannot proceed; assert no success alert
  // exists (nothing broadcast). A disabled submit button cannot fire, so this is
  // the block holding, not a race.
  await expect(mintButton).toBeDisabled();
  await expect(page.getByTestId('mint-success')).toHaveCount(0);

  // ─── 6. Prove the blocking coin is genuinely the dirty one ────────────
  // Assert the card is in the `assets` bucket, marked best fit and not picked,
  // with the inscription named by id, so the block is a real asset refusal on
  // this coin, not an incidental disable.
  await openCoinList(page);
  const assetRow = coinCard(page, inscribedOutpoint);
  await expect(assetRow).toBeVisible();
  await expect(assetRow).toHaveAttribute('data-bucket', 'assets');
  await expect(assetRow.getByTestId('utxo-best-fit')).toHaveText('Best fit, not picked');
  await expect(assetRow.getByTestId('utxo-recommended')).toHaveCount(0);
  await expect(assetRow.getByTestId('utxo-row-pick')).toBeEnabled();
  const detail = assetRow.getByTestId('utxo-row-assets');
  await expect(detail).toContainText('Inscription');
  const detailId = detail.locator(`a[title="${inscribed.inscriptionId}"]`);
  // The card's line is the SDK's coinCardView text.
  await expect(detailId).toHaveText(`Inscription ${shortenIdentifier(inscribed.inscriptionId)}`);

  // ─── 6b. The show-the-row UNAVAILABLE state, proven + in the frame ────
  // The clean sub-floor coin is too small to cover the fee, so it renders as a
  // dimmed, unpickable "Can’t be picked: too small at N sat/vB." card (naming the rate as the
  // variable). This is the one thing a picture answers that a DOM assertion
  // can't — whether dimmed reads as deliberate — so it is captured in the
  // screenshot below, and asserted here so the spec fails if the state regresses.
  const unavailableRow = page.locator('[data-testid="utxo-row"].mint-coin-off').first();
  await expect(unavailableRow).toBeVisible();
  await expect(unavailableRow.locator('[data-testid="utxo-cant-fund"]')).toContainText(/^Can’t be picked:\stoo\ssmall\sat\s[\d.]+\ssat\/vB\.$/); // the SDK keeps the number and its unit together with U+00A0
  // Unpickable: its radio is disabled (the handler refuses it too).
  await expect(unavailableRow.getByTestId('utxo-row-pick')).toBeDisabled();

  await shot(page, '03-picker-open-dirty-proof', true);

  // The button stays disabled with the list open: the block is not lifted by
  // merely viewing the coin, only by deliberately picking its card (not
  // exercised here; the point of this spec is the block).
  await expect(mintButton).toBeDisabled();
});

/**
 * The other side of the one-address rule (ordpool-sdk 56ab0d89): a coin whose
 * only asset sits on the sat the new cat goes onto, and stays there, in
 * output 0, at the wallet's one address, is not blocked. The SDK says so in
 * one info line; no warning, no notice, Mint enabled.
 *
 * Runs after the block cell, on the same address: the 100 000-sat coin from
 * that cell (inscription half way in) stays blocked, so the recommendation is
 * this smaller coin, the smallest covering one that needs no decision.
 */
test('one-address wallet: an inscription on the landing sat stays put, so the coin is taken: one info line, no warning (unisat, real ord)', async () => {
  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  await approveUnisatConnect(new Set(context.pages()), { reloadedPage: page });
  await page.bringToFront();
  const paymentAddress = await readPaymentAddress(page);

  const seeded = await seedInscribedCoin({ address: paymentAddress, valueSats: 30_000 });
  const outpoint = `${seeded.txid}:${seeded.vout}`;
  expect(seeded.satpoint).toBe(`${outpoint}:0`);
  const rare = await rareSatAt(outpoint);
  console.log(`[landing-unisat] inscription ${seeded.inscriptionId} on ${seeded.satpoint}, landing sat: ${rare ?? 'plain'}`);

  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveUnisatConnect(knownPagesBeforeReload, { reloadedPage: page });
  await page.bringToFront();
  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]');
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');

  const short = shortenIdentifier(seeded.inscriptionId);
  const info = page.getByTestId('mint-landing-info-line');
  await expect(info).toHaveText([
    rare
      ? `The new cat is minted on the sat of Inscription ${short}, which is also ${rare}. Neither is lost: both stay yours, and the sat now also carries the new cat.`
      : `The new cat is minted on the sat of Inscription ${short}. It is not lost: it stays yours and now also carries the new cat.`,
  ]);
  await expect(page.getByTestId('funding-warning')).toHaveCount(0);
  await expect(page.getByTestId('funding-asset-notice')).toHaveCount(0);
  await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(0);
  const mintButton = page.getByTestId('mint-cat-button');
  await expect(mintButton).toBeEnabled();
  expect(await info.first().evaluate((e) => ({ warning: e.closest('.mint-danger, .mint-attention') !== null, onCta: e.closest('button') !== null }))).toEqual({ warning: false, onCta: false });

  // The coin the page will spend is this one: the cost details name it as
  // the coin paid from.
  const details = page.locator('[data-testid="mint-cost-details"]');
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator('summary').click();
  await expect(page.getByTestId('paid-from-outpoint')).toBeVisible();
  await expect(page.getByTestId('paid-from-outpoint')).toHaveAttribute('title', outpoint);
  await shot(page, '04-landing-taken', true);
});
