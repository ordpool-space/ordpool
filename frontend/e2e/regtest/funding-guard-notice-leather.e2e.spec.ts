/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock, Leather 6.102.0 (.crx, onboarded by onboardLeather)
 * Faked:  ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs); Leather's vendor backends (mempool.space reads, leather.io, hiro.so, price feeds, telemetry) -> installLeatherOfflineRoutes (ordpool-sdk, captured)
 * Proves: on a separate-address wallet with a dirty-only pool whose coin carries an inscription on its first sat, the new cat goes onto that sat at the wallet's own ordinals address: the SDK's info line names the inscription, and the rare sat when that sat is one, no notice and no checkbox, Mint stays enabled beside it, and the coin card names the inscription too
 */
/* eslint-disable no-console */
import { shortenIdentifier } from 'ordpool-sdk';
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  seedInscribedCoin,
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
import { rareSatAt } from './landing-rare';

/**
 * E2E (regtest): the SEPARATE-ADDRESS cell, an asset coin as the only funding, CTA ENABLED.
 *
 * The third funding-panel state, and the one that needs a wallet the other two
 * specs can't provide: a SEPARATE-address wallet (payment != ordinals) with a
 * genuinely DIRTY-ONLY pool. Leather is separate-address (its connector fills
 * paymentAddress and ordinalsAddress from two different derivations, so
 * isOneAddressWallet reads it as separate).
 *
 * WHY THIS RUNS ON THE INSCRIBE-DIRTY-MATRIX LANE, not the mint lane: a
 * dirty-only pool needs an UNCONTAMINATED payment address, and the mint lane
 * cannot give leather one. The freshly-onboarded p2wpkh wallets (unisat, wizz,
 * leather) all derive the SAME payment address from one test mnemonic, so on the
 * mint lane leather's address is loaded with every unisat/wizz/leather spec's
 * seeds (a fresh user-data-dir does NOT mean a fresh address). The
 * inscribe-dirty-matrix lane runs only the Xverse-driven matrix, which seeds to
 * the Xverse address, a different derivation, so leather's shared p2wpkh address
 * is untouched here and the ONLY coin is the one we seed. The premise guard below
 * enforces exactly that.
 *
 * THE PREMISE GUARD (this cell's equivalent of the matrices'
 * assertDirtyCoinIsBestFit): before the page reads anything, assert the pool is
 * dirty-ONLY, i.e. the payment address holds EXACTLY the seeded coin and nothing
 * else. Without it, a stray clean coin would silently turn asset-notice into auto
 * and the notice assertions would be testing nothing, which is exactly how the
 * shared-vault leftovers slipped past on the Xverse attempt.
 *
 * The dirty coin is a real inscription-bearing UTXO at 10,000 sat: covering (the
 * mint needs far less) and <= AUTO_SCAN_MAX_VALUE_SAT, so it is auto-scanned to
 * bucket 'assets' with the inscription id in the detail. seedInscribedCoin puts
 * the inscription on the coin's first sat, the sat the new cat goes onto, and
 * that sat goes to the wallet's own ordinals address: the inscription is not
 * lost. So this asserts:
 *   - the SDK's info line names the inscription, no funding notice and no
 *     checkbox stand beside it, and the Mint button stays ENABLED beside it, and
 *   - the picker flags the coin (asset-found badge, inscription named).
 * It deliberately does NOT click Mint. The one-address BLOCK is the mirror in
 * funding-guard-warning-block-unisat.e2e.spec.ts.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FRONTEND_URL = regtestServiceUrls().app;
const MINT_PATH = '/cat21-mint';

// Covering (mint needs ~700-1300 at 1 sat/vB) and <= AUTO_SCAN_MAX_VALUE_SAT
// (50k), so the coin is auto-scanned to 'assets' and the page can name it.
const INSCRIBED_POSTAGE_SATS = 10_000;

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.LEATHER_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/leather');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let extensionId: string;

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `funding-guard-notice-leather-${name}.png`),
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

  const workingDir = path.resolve(RESULTS_DIR, `leather-notice-user-data-dir-${process.pid}-${Date.now()}`);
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

test('separate-address wallet, dirty-only pool, the inscription on the landing sat: one info line, no notice, Mint enabled (leather, real ord)', async () => {
  // ─── 1. Open /cat21-mint, connect Leather (separate-address, fresh) ──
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
  console.log(`[notice-leather] payment=${paymentAddress}`);
  expect(paymentAddress).toMatch(/^bcrt1[qp]|^2/);

  // ─── 2. Seed a REAL inscribed coin as the ONLY funding candidate ──────
  const inscribed = await seedInscribedCoin({
    address: paymentAddress,
    postageSats: INSCRIBED_POSTAGE_SATS,
  });
  const inscribedOutpoint = `${inscribed.txid}:${inscribed.vout}`;
  console.log(`[notice-leather] inscribed coin ${inscribedOutpoint} value=${inscribed.value} id=${inscribed.inscriptionId}`);
  expect(inscribed.value).toBe(INSCRIBED_POSTAGE_SATS);

  // ─── 3. THE PREMISE GUARD: the pool is dirty-ONLY ─────────────────────
  // The asset-notice status only means something if NO clean coin covers. On a
  // fresh leather address the seeded coin must be the ONLY coin; assert that
  // BEFORE the page reads anything, so a stray clean coin fails here at setup
  // (naming the trap) instead of silently turning asset-notice into auto and
  // making the notice assertions vacuous. This is the notice path's equivalent
  // of the matrices' assertDirtyCoinIsBestFit.
  const pool = await getUtxos(paymentAddress);
  expect(pool.length, `dirty-only premise: leather payment addr must hold ONLY the seeded coin, holds ${JSON.stringify(pool.map((u) => `${u.txid}:${u.vout}=${u.value}`))}`).toBe(1);
  expect(`${pool[0].txid}:${pool[0].vout}`).toBe(inscribedOutpoint);

  // ─── 4. Reload so the orchestrator re-fetches + scans ─────────────────
  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveLeatherConnect(knownPagesBeforeReload, { reloadedPage: page });
  await page.bringToFront();

  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]').first();
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');

  // ─── 5. THE INFO LINE: the inscription stays on its sat, under the new cat
  // The new cat goes onto the coin's first sat, which carries the inscription,
  // and that sat goes to the wallet's own ordinals address: nothing is lost.
  // The SDK says so in one info line; no notice says the inscription leaves,
  // no checkbox asks, and the Mint button stays ENABLED.
  // A seeded coin often opens on a block's first sat, a rare sat: the SDK then
  // names it in the same line, read here from the index, never assumed.
  const rare = await rareSatAt(inscribedOutpoint);
  console.log(`[notice-leather] landing sat: ${rare ?? 'plain'}`);
  const short = shortenIdentifier(inscribed.inscriptionId);
  const info = page.getByTestId('mint-landing-info-line');
  await expect(info).toHaveText([
    rare
      ? `The new cat is minted on the sat of Inscription ${short}, which is also ${rare}. Neither is lost: both stay yours, and the sat now also carries the new cat.`
      : `The new cat is minted on the sat of Inscription ${short}. It is not lost: it stays yours and now also carries the new cat.`,
  ]);
  await expect(page.getByTestId('funding-asset-notice')).toHaveCount(0);
  await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(0);
  const infoPlace = await info.first().evaluate((e) => ({
    warning: e.closest('.mint-danger, .mint-attention') !== null,
    onCta: e.closest('button') !== null,
  }));
  expect(infoPlace).toEqual({ warning: false, onCta: false });

  const mintButton = page.getByTestId('mint-cat-button');
  await expect(mintButton).toBeVisible();
  await expect(mintButton).toBeEnabled();
  // The info line and the enabled CTA are readable together (FAMILY_UX rule).
  await mintButton.scrollIntoViewIfNeeded();
  await expect(info.first()).toBeInViewport();
  await expect(mintButton).toBeInViewport();
  await shot(page, '01-info-enabled-viewport');
  await shot(page, '02-info-enabled-fullpage');

  // ─── 6. Prove the coin is genuinely the dirty one (picker) ────────────
  await openCoinList(page);
  const assetRow = coinCard(page, inscribedOutpoint);
  await expect(assetRow).toBeVisible();
  await expect(assetRow).toHaveAttribute('data-bucket', 'assets');
  const detail = assetRow.getByTestId('utxo-row-assets');
  await expect(detail).toContainText('Inscription');
  const detailId = detail.locator(`a[title="${inscribed.inscriptionId}"]`);
  // The card's line is the SDK's coinCardView text.
  await expect(detailId).toHaveText(`Inscription ${shortenIdentifier(inscribed.inscriptionId)}`);
  await shot(page, '03-picker-open-dirty-proof');

  // Deliberately NOT minting: the proof here is the page's words and the
  // enabled CTA; the spend of a coin like this is proven on chain in
  // inscribe-mint.e2e.spec.ts (a real cat coin under the new inscription).
});
