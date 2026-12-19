/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock, Xverse 2.3.2 (.crx, vault seeded by the SDK global-setup)
 * Faked:  ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs); ord /output/* (context route) -> cleanOutputFixture (ordpool-sdk) for every outpoint; Xverse's vendor backend -> installXverseOfflineRoutes (ordpool-sdk, captured); the asset-scanner test's page route lets the seeded cat coin's /output/* through to the real regtest cat21-ord and stock ord and hands every other outpoint to the context route; the broadcast-failure test's page route POST /api/tx -> a hand-written 400
 * Proves: the /cat21-mint page mints a CAT-21 through Xverse (locktime 21, every input sequence >= 0xfffffffe, output 0 at 546 sat, parses as a cat); fee tiles set the rate and rates below 0.1 keep Mint disabled; a cat-flagged coin names the cat on its card and picking the card spends it; a cancelled sign and a rejected broadcast show an error and no success; a typed rate (100, and 1 against a hot fee preset) is the on-chain rate
 */
/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { Cat21ParserService, DigitalArtifactType } from 'ordpool-parser';

// Shared regtest helpers + the Xverse approval-popup machinery, single-
// sourced from the SDK's compiled `ordpool-sdk/e2e` barrel.
import {
  waitForUtxoAt,
  waitForElectrsSync,
  rpc,
  mineBlocks,
  waitForTxConfirmed,
  waitForApprovalPopup,
  raceApprovalPopup,
  approvalGate,
  clickApprovalAndRequireClose,
  approveXverseSignPopup,
  installContextErrorGuard,
  installXverseOfflineRoutes,
  PASSWORD_BY_WALLET,
  launchWalletContext,
  regtestServiceUrls,
  regtestWallet,
  seedCatCoin,
  getCat21OrdOutputCats,
  seedInscribedCoin,
  getStockOrdInscription,
  waitForOrdStockSync,
  waitForOrdSync,
  getOrdInscription,
  getUtxos,
} from 'ordpool-sdk/e2e';
import { shortenIdentifier } from 'ordpool-sdk';
import { rareSatAt } from './landing-rare';
import { connectedWalletButton, readPaymentAddress } from './payment-address';
import { coinCard, expectCatCoinRefusedThenPickAnother, openCoinList } from './coin-list';
import { cleanOutputFixture } from 'ordpool-sdk/testing';

/**
 * E2E (regtest mint) — ordpool /cat21-mint
 *
 * Drives the real Angular `/cat21-mint` page through a complete CAT-21
 * mint round-trip:
 *
 *   1. Launch Chromium headed under xvfb with the cached Xverse `.crx`
 *      loaded (its seed `user-data-dir` was produced by the SDK's
 *      global-setup against Bitcoin Regtest with the local electrs URL).
 *   2. Unlock the Xverse vault with PASSWORD_BY_WALLET.xverse, the
 *      password the SDK global-setup seeded it with.
 *   3. Navigate to the app's /cat21-mint (the static build the workflow
 *      serves on the slot's app port).
 *   4. Click the connect-wallet affordance, approve the Xverse connect
 *      popup, read back the connected payment + ordinals addresses
 *      from the rendered UI.
 *   5. Fund the wallet's payment address via `sendtoaddress`, mine a
 *      block, wait for electrs to index the funding UTXO.
 *   6. Wait for the UI to surface at least one viable UTXO row, pick
 *      a sensible fee rate from the rate input (we ship 1 sat/vB), and
 *      click Mint.
 *   7. Approve the Xverse sign popup; wait for the success alert.
 *   8. Pull the broadcast txid off the success link, mine another
 *      block, fetch via electrs, and assert the on-chain tx is a
 *      well-formed CAT-21 (locktime=21, parses through
 *      `Cat21ParserService`).
 *
 * The spec is intentionally CI-only (the workflow downloads the
 * unverified Xverse .crx into a runner that gets torn down). The
 * config refuses to run it locally — see `playwright.regtest.config.ts`.
 *
 * COVERAGE TRIGGER: this spec boots the real `/cat21-mint` page, so the
 * regtest lane must fire when the components it renders change. Because
 * `frontend/src/**` is too broad for this ~20-min lane, the workflow's
 * `push.paths` names the specific `_ordpool` component dirs instead. If
 * this spec starts booting another `_ordpool` component, add that dir to
 * the `paths` block in `.github/workflows/e2e-regtest-mint.yml` - a
 * component the filter omits can break this spec with no lane to catch it.
 */

const FRONTEND_URL = regtestServiceUrls().app;

/** The bitcoind wallet the SDK's bootstrap creates and its helpers spend from. */
const RPC_WALLET_ARG = `-rpcwallet=${regtestWallet()}`;
const MINT_PATH = '/cat21-mint';

// In regtest, 1 BTC = 100M sats. Fund with 0.001 BTC (100,000 sats) —
// plenty of headroom for the 546-sat output + miner fee at any
// reasonable rate, and large enough that the UI's auto-pick lands on
// our funding UTXO as the only viable row.
const FUND_AMOUNT_BTC = 0.001;
const FUND_AMOUNT_SATS = Math.round(FUND_AMOUNT_BTC * 1e8);

// The SDK ships its unpacked Xverse extension + seed user-data-dir
// under its own e2e/ directory. The workflow caches both and they
// land in node_modules at runtime via `npm ci`.
const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.XVERSE_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/xverse');
const SEED_USER_DATA_DIR =
  process.env.XVERSE_SEED_USER_DATA_DIR
  ?? path.resolve(__dirname, '../../test-results/xverse-seed-user-data-dir');

const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

// cat21-ord (cats) and the fees stub, as the regtest stack publishes them.
const CAT21_ORD_URL = regtestServiceUrls().ord;
const FEES_STUB_URL = regtestServiceUrls().feesStub;

let context: BrowserContext;
let extensionId: string;
// Hoisted state shared across `test()` blocks in this file. Set by the
// full mint round-trip, consumed by the asset-scanner regression below.
// We don't reseed the Xverse vault between tests — the persistent
// context's localStorage already remembers the connected wallet, so a
// fresh page auto-reconnects to the same payment address.
let sharedPaymentAddress: string | undefined;

// TS narrowing message for sharedPaymentAddress reads throughout the
// suite. beforeAll structurally sets sharedPaymentAddress; every
// `if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET)`
// below is a type-checker gate, not an ordering guard. If it fires,
// beforeAll itself would have failed and Playwright would have
// reported that first. Serial mode (below) removes any remaining
// "test N ran before test 1" concern.
const SHARED_ADDR_UNSET = 'sharedPaymentAddress not initialized (beforeAll should have set it)';

// File-scope serial mode: tests in this spec share a connected wallet
// + funded UTXOs on regtest. Serial mode makes Playwright run tests
// in file order and skip subsequent tests when one earlier in the
// file fails, so a broken beforeAll or first test doesn't cascade
// into misleading downstream errors.
test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `cat21-mint-regtest-${name}.png`),
    fullPage: true,
  });
}

/** Xverse's sign popup, recognised by its review screen. */
const xverseSignApproval = approvalGate({
  url: /^chrome-extension:\/\//,
  control: (p) => p.getByText(/review transaction/i).first(),
});

/** Xverse's connect popup, recognised by its approve control. */
const xverseConnectApproval = approvalGate({
  url: /^chrome-extension:\/\//,
  control: (p) => p.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first(),
});

/**
 * After a reload the app restores the wallet from storage and shows it as
 * connected without asking Xverse; approve the connect popup only if Xverse
 * opens one anyway.
 */
async function reconnectXverse(page: Page, knownPages: Set<Page>): Promise<void> {
  const race = await raceApprovalPopup({
    context,
    knownPages,
    isApproval: xverseConnectApproval,
    noPopupState: connectedWalletButton(page),
  });
  if (race.outcome === 'no-popup') return;
  await race.page.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first().click();
  await expect(connectedWalletButton(page)).toBeVisible();
  await race.page.close();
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
    throw new Error(
      `Xverse extension not unpacked at ${EXT_PATH}. The workflow should ` +
      'have run the SDK\'s playwright-bootstrap.sh to populate it.',
    );
  }
  if (!fs.existsSync(path.join(SEED_USER_DATA_DIR, 'Default'))) {
    throw new Error(
      `Xverse seed user-data-dir missing at ${SEED_USER_DATA_DIR}. The SDK's ` +
      'global-setup should have produced it before this spec ran.',
    );
  }

  // Cheap regtest sanity check: confirm bitcoind is up + the chain has
  // matured 101 blocks (coinbase maturity requirement). The workflow's
  // earlier "wait for stack" step has already proved the fees stub answers, but a
  // missing 101-block tip is the kind of failure mode that produces a
  // mysterious mid-spec "insufficient funds" rather than a clean error.
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(
      `regtest tip is ${tip} (<101). The SDK's regtest-bootstrap.sh should ` +
      'have mined past coinbase maturity before this spec ran.',
    );
  }

  // Clone the seed user-data-dir so we don't mutate the original — the
  // suite may retry, and a partially-onboarded vault from a prior run
  // would poison the unlock step.
  const workingDir = `${SEED_USER_DATA_DIR}.mintpage-${process.pid}-${Date.now()}`;
  fs.cpSync(SEED_USER_DATA_DIR, workingDir, { recursive: true });
  for (const stale of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    fs.rmSync(path.join(workingDir, stale), { force: true });
  }

  context = await launchWalletContext({
    wallet: 'xverse',
    extensionPath: EXT_PATH,
    userDataDir: workingDir,
  });
  await installXverseOfflineRoutes(context);
  errorGuard = installContextErrorGuard(context);

  // Funding-safety force-scan (the SDK orchestrator's fundingRecommendation$)
  // probes ord `/output/<outpoint>` for every covering candidate, regardless of
  // size. On regtest those outpoints don't exist at the prod ord hosts baked into
  // the frontend, so without a mock they 404 -> the funding coin lands in the
  // `failed` bucket -> the SDK refuses to safe-auto-fund and the Mint button stays
  // disabled. Every mint-flow test funds with a plain payment, so classify each
  // outpoint clean at the CONTEXT level. The asset-scanner test registers its own
  // page-level `**/output/*` route, which Playwright evaluates before this one, so
  // its cat-bearing outpoint is still named on its coin card.
  // With /output answered here, no test in this file reads a funding coin's
  // real sats, so they fund with a plain sendtoaddress: fundCommonSats would
  // add nothing, and the asset-scanner test needs the funding txid.
  await context.route('**/output/*', async (route) => {
    // Canonical /output shape from the SDK's cleanOutputFixture, so this mock
    // tracks the classifier contract instead of drifting from it. A hand-written
    // body that omitted `sat_ranges` is what reddened both base mint lanes once
    // the classifier began requiring proof-of-indexing; the fixture carries the
    // ranges a real indexed output has, and an SDK spec pins it to the
    // classifier. Route each host to its half: the stock ord gets the
    // ord response, cat21-ord the cats.
    const fx = cleanOutputFixture();
    const body = route.request().url().startsWith(CAT21_ORD_URL) ? fx.cat21Ord : fx.ord;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });

  let [worker] = context.serviceWorkers();
  if (!worker) {
    worker = await context.waitForEvent('serviceworker');
  }
  extensionId = worker.url().split('/')[2];
});

test.afterAll(async () => {
  await context?.close();
});

test('cat21 mint round-trip on regtest via the Angular /cat21-mint page + Xverse', async () => {
  // ─── 1. Unlock the vault ───────────────────────────────────────
  const primer = await context.newPage();
  await primer.setViewportSize({ width: 400, height: 800 });
  await primer.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });
  await primer.waitForFunction(() => {
    const t = (document.body.innerText || '').toLowerCase();
    return t.includes('unlock') || t.includes('account 1');
  }, undefined, { polling: 250 });
  if (/unlock/i.test(await primer.locator('body').innerText())) {
    await primer.locator('input[type="password"]').first().fill(PASSWORD_BY_WALLET.xverse);
    await primer.getByRole('button', { name: /^unlock$/i }).first().click();
    await primer.waitForFunction(() => {
      const t = (document.body.innerText || '').toLowerCase();
      return t.includes('account 1') || t.includes('not now') || t.includes('zest') || t.includes('send');
    }, undefined, { polling: 250 });
  }
  // The unlocked dashboard may carry a "Not now" prompt; it is read off the
  // screen the wait above settled on, not waited for.
  const notNow = primer.getByText('Not now', { exact: true }).first();
  if (await notNow.isVisible()) {
    await notNow.click();
    await expect(notNow).toBeHidden();
  }
  await shot(primer, '01-unlocked');
  await primer.close();

  // ─── 2. Open /cat21-mint, click Connect, approve in Xverse ─────
  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  await shot(page, '02-page-loaded');

  // The connect link in the mint page reads "connect your wallet" and
  // sits inside the form when no wallet is yet bound. The wallet picker
  // is a ngb-modal that opens with the supported wallet list.
  const connectTrigger = page.getByTestId('connect-wallet-trigger').first();
  await expect(connectTrigger).toBeVisible();

  const knownPagesBeforeConnect = new Set(context.pages());
  await connectTrigger.click();
  // Picker modal: pick Xverse. The matrix-driven picker renders the wallet
  // name as text with a per-wallet Connect button carrying a stable testid.
  await page.getByTestId('wallet-connect-xverse').click();
  await shot(page, '03-picker-clicked');

  // Xverse opens a connect-approval popup in a new tab
  const approvalConnect = await waitForApprovalPopup({
    context,
    knownPages: knownPagesBeforeConnect,
    isApproval: xverseConnectApproval,
  });
  await shot(approvalConnect, '04-connect-approval');
  // Xverse keeps its connect popup open after approving (it shows the
  // dashboard), so the app rendering the connected wallet is the proof the
  // click landed.
  await approvalConnect.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i })
    .first().click();
  await expect(connectedWalletButton(page)).toBeVisible();
  // Closing the connect popup forces Xverse to open a FRESH tab for the
  // sign step later — see the SDK roundtrip spec's notes for why.
  await approvalConnect.close();

  // ─── 3. Read the payment address from the wallet popover ───────
  const paymentAddress = await readPaymentAddress(page);
  console.log(`[mint-page] payment=${paymentAddress}`);
  expect(paymentAddress).toMatch(/^bcrt1q/);
  const wallet = { paymentAddress };
  sharedPaymentAddress = paymentAddress;

  // ─── 4. Fund the payment address, mine, wait for electrs ──────
  const fundTxid = rpc(RPC_WALLET_ARG, 'sendtoaddress', wallet.paymentAddress, String(FUND_AMOUNT_BTC)).trim();
  console.log(`[mint-page] funded ${wallet.paymentAddress} with ${FUND_AMOUNT_BTC} BTC tx=${fundTxid}`);
  const fundedTip = mineBlocks(1);
  await waitForElectrsSync(fundedTip);

  // Poll the address→utxo index until the funding UTXO is visible.
  // waitForElectrsSync only confirms the block HEIGHT; electrs indexes
  // the address→utxo mapping a tick later, so an immediate getUtxos can
  // miss the fresh output.
  await waitForUtxoAt(wallet.paymentAddress, FUND_AMOUNT_SATS);

  // ─── 4b. Reload page to refresh UTXO state ─────────────────────
  // The orchestrator fires getUtxos once on connect — funding the
  // wallet via RPC AFTER connect doesn't trigger a re-fetch. A
  // page reload forces a fresh utxos$ pipeline. The SDK persists
  // the last-connected wallet in localStorage.
  const knownPagesBeforeReload = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await reconnectXverse(page, knownPagesBeforeReload);
  await shot(page, '04b-reloaded');

  // ─── 5. Drive the fee picker + cost line; wait for the Mint button ─
  // The mint form's fee-rate input uses `[formControl]="cfeeRate"`
  // (FormControl reference), which doesn't emit a `formControlName`
  // attribute. Pin it by the surrounding input-group label instead.
  const feeRateInput = page.locator(
    '[data-testid="cat21-fee-rate"]',
  ).first();

  // ─── 5a. Fee picker tier click round-trip ─────────────────────
  // `<app-ordpool-fees-box-clickable>` renders four anchor tiles
  // (economy, hour, halfHour, fastest) bound to the values from
  // StateService.recommendedFees$. Clicking a tile emits
  // `feeClicked.emit(<rate>)` → the parent's `setFeeRate($event)` →
  // `cfeeRate.setValue()` → the number input's value updates.
  // The stub's WS frame supplies {fastest:5, halfHour:3, hour:1,
  // economy:1, minimum:1}.
  //
  // We exercise the picker inline with test 1 because a follow-up
  // standalone test on a separate page hit a state where Xverse's
  // vault unexpectedly looked reset (test-failed-3.png artifact on
  // run 27481577440 showed the "Create new wallet" onboarding
  // screen on the third page). Keeping the picker proof inside the
  // already-connected test 1 avoids that whole class of flake.
  const tiles = page.getByTestId('fee-tile');
  await expect(tiles).toHaveCount(4);
  // Order on screen: 0=economy, 1=hour, 2=halfHour, 3=fastest. Every
  // segment fills the field; economy and hour share the rate 1 here, so the
  // three that differ prove the field follows the clicked segment.
  await tiles.nth(3).click(); // fastest -> 5 sat/vB
  await expect(feeRateInput).toHaveValue('5');
  await tiles.nth(2).click(); // halfHour -> 3 sat/vB
  await expect(feeRateInput).toHaveValue('3');
  await tiles.nth(1).click(); // hour -> 1 sat/vB
  await expect(feeRateInput).toHaveValue('1');
  await shot(page, '05-fee-picker-tier-clicks');

  // ─── 5b. Fee-rate floor validation ────────────────────────────
  // `cfeeRate` is bound by `[Validators.required, Validators.min(0.1)]`.
  // Below 0.1 sat/vB Bitcoin Core's default `-minrelaytxfee` rejects
  // the broadcast, so the form has to refuse the input client-side.
  // We type 0 and 0.05, assert the Mint button stays disabled, then
  // reset to 1 for the rest of the round-trip.
  const mintButton = page.getByTestId('mint-cat-button');
  await feeRateInput.fill('0');
  await feeRateInput.press('Tab');
  await expect(mintButton).toBeDisabled();
  await feeRateInput.fill('0.05');
  await feeRateInput.press('Tab');
  await expect(mintButton).toBeDisabled();

  // Final manual override (also pins the rate the rest of the
  // mint round-trip will use).
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');
  await shot(page, '05-fee-set');

  await expect(mintButton).toBeEnabled();
  await shot(page, '06-ready-to-mint');

  // ─── 6. Click Mint, approve sign popup ─────────────────────────
  const knownPagesBeforeSign = new Set(context.pages());
  await mintButton.click();

  await approveXverseSignPopup({
    context,
    knownPages: knownPagesBeforeSign,
    label: 'Xverse approvalSign',
    onScreenshot: (p) => shot(p, '07-sign-approval'),
  });

  // ─── 7. Wait for success card + extract broadcast txid ────────
  const successAlert = page.getByTestId('mint-success');
  await expect(successAlert).toBeVisible();
  await shot(page, '08-success');

  const successLink = successAlert.locator('a').first();
  const successHref = await successLink.getAttribute('href');
  expect(successHref).toBeTruthy();
  const txidMatch = successHref!.match(/\/tx\/([0-9a-f]{64})/);
  expect(txidMatch).not.toBeNull();
  const broadcastTxid = txidMatch![1];
  console.log(`[mint-page] success txid = ${broadcastTxid}`);

  // ─── 8. Mine the confirmation block, parse the cat21 ───────────
  const confirmedTip = mineBlocks(1);
  await waitForElectrsSync(confirmedTip);
  const esploraTx = await waitForTxConfirmed(broadcastTxid);
  console.log(`[mint-page] locktime=${esploraTx.locktime}  block_hash=${esploraTx.status.block_hash}`);
  expect(esploraTx.locktime).toBe(21);
  expect(esploraTx.status.block_hash).toBeTruthy();

  // ─── 8a. RBF prevention ──────────────────────────────────────
  // CAT-21 inputs MUST have sequence ≥ 0xfffffffe — anything lower
  // signals RBF, and an RBF-replaceable mint can be "accelerated"
  // by a wallet (or by a paid accelerator service) which drops the
  // `nLockTime=21` and silently kills the cat. This is exactly
  // what happened in the Xverse RBF incident of 2024 — see
  // `project_cat21_must_not_signal_rbf.md`. Any future regression
  // in the orchestrator's PSBT builder (or in any wallet connector)
  // that signs with a lower sequence would slip past the
  // `locktime === 21` check alone, so we pin every input here.
  expect(esploraTx.vin.length).toBeGreaterThan(0);
  for (const vin of esploraTx.vin) {
    expect(vin.sequence).toBeGreaterThanOrEqual(0xfffffffe);
  }

  // ─── 8b. Output integrity ────────────────────────────────────
  // The cat sat lives on the FIRST sat of output 0 per ordinal
  // theory. CAT-21 protocol fixes that output at exactly 546 sat
  // (the segwit dust threshold). If a wallet quietly reshuffles
  // outputs (e.g. drops the dust output to "save sats") the cat is
  // gone even though `locktime=21` and parseability still hold,
  // because ord assigns the cat number to whatever the FIRST sat of
  // the FIRST output is. Verifying the output structure here
  // protects against that whole class of wallet-side fiddling.
  expect(esploraTx.vout.length).toBeGreaterThanOrEqual(1);
  expect(esploraTx.vout[0].value).toBe(546);

  const parsed = Cat21ParserService.parse(esploraTx);
  expect(parsed).not.toBeNull();
  expect(parsed!.type).toBe(DigitalArtifactType.Cat21);
  expect(parsed!.transactionId).toBe(broadcastTxid);
  expect(parsed!.getImage()).toMatch(/^<svg/);
});

/**
 * A real cat on a funding coin, named on its card and refused as the mint's
 * funding coin.
 *
 * `seedCatCoin` mints a real cat onto a fresh 15_000-sat coin at the page's
 * payment address; cat21-ord and stock ord index it, and the test reads the
 * cat's satpoint back from cat21-ord. The coin's `/output` and the cat's
 * number lookup reach the real regtest services; every other outpoint keeps
 * the context route's clean answer.
 *
 * What this proves:
 *   1. The scan names the real cat on its coin card, by the number cat21-ord
 *      gives, linked to its page.
 *   2. The cat sits on the coin's first sat, the sat a new cat goes onto, so
 *      the SDK refuses a mint paid by that coin outright: its sentence names
 *      the cat before the disabled button, beside "Choose another coin", and
 *      no other coin is taken in its place.
 *   3. The coin picked next pays. On chain that coin is spent, the cat coin is
 *      not, and cat21-ord still shows the cat at the same satpoint.
 */
test('asset scanner: a real cat on a funding coin is named on its card and the mint refuses that coin', async () => {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);
  const paymentAddress = sharedPaymentAddress;

  // ─── 1. A real cat on a fresh coin at the payment address ─────
  // 15_000 sat covers the mint and is under AUTO_SCAN_MAX_VALUE_SAT, so the
  // auto-scan reads it.
  const catCoin = await seedCatCoin({ ordinalsAddress: paymentAddress, valueSats: 15_000 });
  const catOutpoint = `${catCoin.txid}:${catCoin.vout}`;
  expect(catCoin.cat.satpoint).toBe(`${catOutpoint}:0`);
  console.log(`[asset-scanner] Cat #${catCoin.cat.catNumber} on ${catCoin.cat.satpoint}`);

  // ─── 2. Open a fresh page; the cat coin is read from the real services
  // Anti-cheating pattern (2026-07-21 orderbook post-mortem): every
  // `/output/` URL is regex-parsed strictly; one that does not match the
  // shape is recorded in `badOutputCalls`, asserted empty at the end.
  const page = await context.newPage();
  const badOutputCalls: string[] = [];
  await page.route('**/output/*', async (route) => {
    const url = route.request().url();
    const m = url.match(/\/output\/([0-9a-f]{64}):(\d+)(?:\?|#|$)/i);
    if (!m) { badOutputCalls.push(url); }
    const requestedOutpoint = m ? `${m[1].toLowerCase()}:${m[2]}` : '';
    if (requestedOutpoint === catOutpoint.toLowerCase()) { await route.continue(); return; }
    await route.fallback();
  });

  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  await shot(page, 'as-01-page-loaded');

  // The persistent context's localStorage remembers the connect from
  // test 1, so the wallet comes back without asking Xverse.
  await reconnectXverse(page, new Set(context.pages()));

  // ─── 3. Open the coin list ─────────────────────────────────────
  await openCoinList(page);
  await shot(page, 'as-02-picker-open');

  // ─── 4. The cat coin's card names the real cat ──────────────────
  const assetRow = coinCard(page, catOutpoint);
  await expect(assetRow).toHaveAttribute('data-bucket', 'assets');
  const detail = assetRow.getByTestId('utxo-row-assets');
  await expect(detail).toBeVisible();
  const catLink = detail.getByTestId('utxo-cat-link');
  await expect(catLink).toHaveText(`Cat #${catCoin.cat.catNumber}`);
  await expect(catLink).toHaveAttribute('href', `https://cat21.space/cat/${catCoin.cat.catNumber}`);
  await shot(page, 'as-03-asset-found-badge');

  // ─── 5. Picking the card: refused outright, then another coin pays
  await assetRow.getByTestId('utxo-row-pick').click();
  const payingOutpoint = await expectCatCoinRefusedThenPickAnother(
    page, catOutpoint, `The coin paying for this mint carries Cat #${catCoin.cat.catNumber} on the sat the new cat goes onto, so it is not used.`,
  );
  await shot(page, 'as-04-other-coin-picked');
  const mintBtn = page.getByTestId('mint-cat-button');
  await expect(mintBtn).toBeEnabled();

  const knownBeforeSign = new Set(context.pages());
  await mintBtn.click();
  await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: 'Xverse asset-scanner sign' });

  const success = page.getByTestId('mint-success');
  await expect(success).toBeVisible();
  const href = await success.locator('a').first().getAttribute('href');
  const txidMatch = href?.match(/\/tx\/([0-9a-f]{64})/);
  if (!txidMatch) throw new Error(`mint success links no tx: ${href}`);
  const mintTxid = txidMatch[1];

  const confTip = mineBlocks(1);
  await waitForElectrsSync(confTip);
  const mintTx = await waitForTxConfirmed(mintTxid);
  expect(mintTx.locktime).toBe(21);
  expect(mintTx.vout[0].value).toBe(546);
  for (const vin of mintTx.vin) {
    expect(vin.sequence).toBeGreaterThanOrEqual(0xfffffffe);
  }

  // ─── 6. On chain: the picked coin paid, the cat coin and its cat stay
  const spent = mintTx.vin.map((v: { txid: string; vout: number }) => `${v.txid}:${v.vout}`);
  expect(spent).toContain(payingOutpoint);
  expect(spent).not.toContain(catOutpoint);
  expect(await getCat21OrdOutputCats(catOutpoint)).toEqual([catCoin.cat.id]);

  expect(
    badOutputCalls,
    `frontend built malformed /output/ URLs: ${JSON.stringify(badOutputCalls)}`,
  ).toHaveLength(0);
});

/**
 * An inscription away from the landing sat of the coin paying a mint: the
 * notice names it, no checkbox asks, and on chain it lands where the coin's
 * tail goes, the change at the payment address.
 *
 * `seedInscribedCoin` with `inscriptionAt: 1000` puts a real inscription at
 * offset 1000 of a 15_000-sat coin at the page's payment address (stock ord
 * reports the satpoint). The mint's output 0 takes the coin's first 546 sats,
 * so the inscription goes into the change, the wallet's own payment address.
 *
 * What this proves:
 *   1. Picking that coin shows the funding notice, and it names the
 *      inscription; no consent checkbox stands beside it, the Mint button is
 *      enabled. The landing sat is told as information only when the index
 *      reports a rare sat there.
 *   2. On chain the mint spends that coin first, and stock ord shows the
 *      inscription on the change output at offset 1000 - 546, at the payment
 *      address.
 */
test('an inscription away from the landing sat: the notice names it, no checkbox, and it lands in the change at the payment address', async () => {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);
  const paymentAddress = sharedPaymentAddress;
  const OFFSET = 1_000;

  // ─── 1. A real inscription at offset 1000 of a fresh coin ─────
  const seeded = await seedInscribedCoin({ address: paymentAddress, valueSats: 15_000, inscriptionAt: OFFSET });
  const coinOutpoint = `${seeded.txid}:${seeded.vout}`;
  expect(seeded.satpoint).toBe(`${coinOutpoint}:${OFFSET}`);
  const short = shortenIdentifier(seeded.inscriptionId);
  const rare = await rareSatAt(coinOutpoint);
  console.log(`[inscription-at] ${seeded.inscriptionId} on ${seeded.satpoint}, landing sat: ${rare ?? 'plain'}`);

  // ─── 2. A fresh page; this coin is read from the real services ──
  const page = await context.newPage();
  await page.route('**/output/*', async (route) => {
    const m = route.request().url().match(/\/output\/([0-9a-f]{64}):(\d+)(?:\?|#|$)/i);
    if (m && `${m[1].toLowerCase()}:${m[2]}` === coinOutpoint.toLowerCase()) { await route.continue(); return; }
    await route.fallback();
  });
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  await reconnectXverse(page, new Set(context.pages()));

  // ─── 3. Pick the coin: the notice names the inscription, no box ──
  await openCoinList(page);
  const row = coinCard(page, coinOutpoint);
  await expect(row).toHaveAttribute('data-bucket', 'assets');
  await row.getByTestId('utxo-row-pick').click();

  const notice = page.getByTestId('funding-asset-notice');
  await expect(notice).toBeVisible();
  const lines = notice.getByTestId('funding-notice-assets').locator('li');
  console.log(`[inscription-at] notice lines: ${JSON.stringify(await lines.allInnerTexts())}`);
  await expect(lines.filter({ hasText: new RegExp(`^\\s*Inscription ${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) })).toHaveCount(1);
  await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(0);
  await expect(page.getByTestId('mint-blocked-reason')).toHaveCount(0);
  const info = page.getByTestId('mint-landing-info-line');
  if (rare) {
    await expect(info).toHaveText([`The new cat is minted on ${rare}. The rare sat is not lost: it stays yours and now carries the new cat.`]);
  } else {
    await expect(info).toHaveCount(0);
  }
  const mintBtn = page.getByTestId('mint-cat-button');
  await expect(mintBtn).toBeEnabled();
  await shot(page, 'ia-01-notice-names-inscription');

  // ─── 4. Mint, then read where the inscription went ──────────────
  const knownBeforeSign = new Set(context.pages());
  await mintBtn.click();
  await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: 'Xverse inscription-at sign' });
  const success = page.getByTestId('mint-success');
  await expect(success).toBeVisible();
  const href = await success.locator('a').first().getAttribute('href');
  const txidMatch = href?.match(/\/tx\/([0-9a-f]{64})/);
  if (!txidMatch) throw new Error(`mint success links no tx: ${href}`);
  const mintTxid = txidMatch[1];

  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  const mintTx = await waitForTxConfirmed(mintTxid);
  await waitForOrdStockSync(tip);
  expect(`${mintTx.vin[0].txid}:${mintTx.vin[0].vout}`).toBe(coinOutpoint);
  expect(mintTx.vout[0].value).toBe(546);
  const changeVout = mintTx.vout.findIndex((o: { scriptpubkey_address?: string }) => o.scriptpubkey_address === paymentAddress);
  expect(changeVout, `the mint has a change output at ${paymentAddress}`).toBeGreaterThan(0);
  const placed = await getStockOrdInscription(seeded.inscriptionId);
  expect({ satpoint: placed.satpoint, address: placed.address, sat: placed.sat }).toEqual({
    satpoint: `${mintTxid}:${changeVout}:${OFFSET - 546}`, address: paymentAddress, sat: seeded.sat,
  });
  await shot(page, 'ia-02-minted');
});

/**
 * Sign-popup cancel — the user changes their mind partway through.
 *
 * Click Mint, wait for the Xverse approval popup, click Cancel
 * (not Confirm). The orchestrator's mint() promise rejects with the
 * sats-connect error, the state machine moves out of `minting`, the
 * success alert MUST NOT appear, no on-chain tx is broadcast. The
 * form stays usable so the user can retry.
 *
 * Catches regressions where:
 *   - the orchestrator doesn't catch the user-cancel rejection and
 *     hangs in `minting` forever (mint button stays disabled);
 *   - the success card renders despite no broadcast happening (the
 *     happy-path branch races the error branch);
 *   - the rejection is swallowed silently and Cat21Service still
 *     attempts to broadcast a zero-byte / unsigned PSBT.
 */
test('sign-popup cancel keeps state coherent', async () => {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);

  const FUND_BTC = 0.0003;
  rpc(RPC_WALLET_ARG, 'sendtoaddress', sharedPaymentAddress, String(FUND_BTC));
  await waitForElectrsSync(mineBlocks(1));

  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });

  // Wait for picker + mint button enabled.
  const mintButton = page.getByTestId('mint-cat-button');
  const feeRateInput = page.locator(
    '[data-testid="cat21-fee-rate"]',
  ).first();
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');
  await expect(mintButton).toBeEnabled();
  await shot(page, 'cancel-01-ready');

  // Click Mint, wait for popup, click Cancel.
  const knownBeforeCancel = new Set(context.pages());
  await mintButton.click();
  const cancelPopup = await waitForApprovalPopup({
    context,
    knownPages: knownBeforeCancel,
    isApproval: xverseSignApproval,
  });
  // "Review transaction" renders before the review has loaded; Xverse can
  // still be on its spinner there, and a click then is lost. An enabled
  // Confirm is the signal the review is interactive, as in the happy path.
  await expect(cancelPopup.getByRole('button', { name: /^confirm$/i }).first()).toBeEnabled();
  await shot(cancelPopup, 'cancel-02-popup');
  // sats-connect logs the rejected request at error level on the app page.
  errorGuard?.expectBrowserError(
    /\[Connect\] Error during sign transaction request/,
    'the spec clicks Cancel in the Xverse sign popup, so sats-connect rejects the sign request',
  );
  await clickApprovalAndRequireClose(
    cancelPopup.getByRole('button', { name: /^cancel$/i }).first(),
    cancelPopup,
    { label: 'Xverse cancel' },
  );

  // A rejected sign surfaces as the mint error, and no success alert.
  await expect(page.getByTestId('mint-error')).toBeVisible();
  await shot(page, 'cancel-03-after-close');
  await expect(page.getByTestId('mint-success')).toHaveCount(0);
});

/**
 * Broadcast-failure error path.
 *
 * The PSBT signs fine but POST `/api/tx` returns 400 (e.g. mempool
 * rejection — non-standard, fee-too-low post-replacement, or a
 * stale-UTXO double-spend). The orchestrator's broadcast call must
 * surface as an error alert, NOT as a fake success. The mock
 * intercepts the broadcast endpoint and returns 400 with a synthetic
 * "test-induced rejection" body.
 */
test('broadcast failure surfaces as an error, not a fake success', async () => {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);

  const FUND_BTC = 0.0003;
  rpc(RPC_WALLET_ARG, 'sendtoaddress', sharedPaymentAddress, String(FUND_BTC));
  await waitForElectrsSync(mineBlocks(1));

  const page = await context.newPage();
  // Reject every POST to /api/tx — the SDK broadcasts via
  // `${mempoolApiUrl}/api/tx`. Status 400 mirrors a real mempool
  // rejection shape; the body is opaque to the spec.
  await page.route('**/api/tx', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 400,
        contentType: 'text/plain',
        headers: { 'access-control-allow-origin': '*' },
        body: 'test-induced broadcast rejection: bad-txns-inputs-missingorspent',
      });
      return;
    }
    await route.continue();
  });
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });

  const mintButton = page.getByTestId('mint-cat-button');
  const feeRateInput = page.locator(
    '[data-testid="cat21-fee-rate"]',
  ).first();
  await feeRateInput.fill('1');
  await feeRateInput.press('Tab');
  await expect(mintButton).toBeEnabled();

  // Click Mint, complete the sign popup successfully; the broadcast
  // fails downstream.
  const knownBeforeBcast = new Set(context.pages());
  await mintButton.click();
  // Chromium logs the fulfilled 400 as a failed resource load on the app page.
  errorGuard?.expectBrowserError(
    /the server responded with a status of 400 \(Bad Request\)/,
    'the spec fulfils POST /api/tx with 400 to prove the broadcast error path',
  );
  await approveXverseSignPopup({ context, knownPages: knownBeforeBcast, label: 'Xverse bcastSign' });

  // Error alert must appear; success alert must NOT.
  const errorAlert = page.getByTestId('mint-error');
  await expect(errorAlert).toBeVisible();
  await shot(page, 'bcast-fail-01-error-alert');
  await expect(page.getByTestId('mint-success')).toHaveCount(0);
});

// Fee-picker proof now lives inline in test 1, before the Mint click.
// A standalone test on a separate page hit a state where Xverse's
// vault appeared reset (test-failed-3.png on run 27481577440 showed
// the "Create new wallet" onboarding screen on page 3 of the context),
// which was much harder to reproduce reliably than the inline
// assertion. Keeping all picker-mechanic asserts inside the already-
// connected test 1 sidesteps that flake entirely.

/**
 * Manual-override end-to-end: the user's typed rate must be EXACTLY
 * the rate that lands on-chain, regardless of what the picker is
 * suggesting at the moment.
 *
 * Mirror of cat21-indexer's mintAtRateAndVerify scenarios. Two real-
 * world cases:
 *
 *   A. "Mempool quiet, user wants a purple cat" (CAT-21 colour
 *      buckets are fee-rate driven — high fees unlock fire at
 *      69 sat/vB, saturated at 420). Default low stub fees stand.
 *      User types 100. Resulting tx fee/vsize ≈ 100 ±1 sat/vB.
 *
 *   B. "Mempool hot, user still wants low." Test POSTs an
 *      "high preset" to the stub's /admin/fees endpoint, which
 *      broadcasts a fresh `fees` snapshot to the WS. The picker
 *      tiles flip to the new values; the user types 1 anyway.
 *      Resulting tx fee/vsize ≈ 1 ±1 sat/vB.
 *
 * Both verify rate flow: input → cfeeRate FormControl →
 * orchestrator.setFeeRate → simulations$ → PSBT → Xverse signing
 * → broadcast → confirmed tx. A regression at any layer surfaces
 * as a mismatch in the on-chain fee_rate.
 */

const HIGH_FEES_PRESET = {
  fastestFee: 100,
  halfHourFee: 60,
  hourFee: 30,
  economyFee: 20,
  minimumFee: 10,
};

async function ordpoolMintAtRate(opts: {
  rate: number;
  scenarioLabel: string;
  /** When true, POST the high preset to the stub before opening the
   *  page so the picker tiles render with values that visibly
   *  disagree with the user's typed rate. Reset on teardown. */
  mockFeesAsHigh?: boolean;
}): Promise<{ broadcastTxid: string; fee: number; vsize: number; rate: number }> {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);

  if (opts.mockFeesAsHigh) {
    const res = await fetch(`${FEES_STUB_URL}/admin/fees`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HIGH_FEES_PRESET),
    });
    if (!res.ok) {
      throw new Error(`stub /admin/fees rejected: ${res.status} ${await res.text()}`);
    }
  }

  try {
    // ─── Fund a fresh UTXO at the shared payment address ─────────
    const FUND_BTC = 0.001;
    const fundTxid = rpc(RPC_WALLET_ARG, 'sendtoaddress', sharedPaymentAddress, String(FUND_BTC)).trim();
    console.log(`[${opts.scenarioLabel}] funded ${sharedPaymentAddress} +${FUND_BTC} BTC tx=${fundTxid}`);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);

    // ─── Open page, auto-reconnect ───────────────────────────────
    const page = await context.newPage();
    await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
    await reconnectXverse(page, new Set(context.pages()));
    await shot(page, `mr-${opts.scenarioLabel}-01-loaded`);

    // ─── Wait for the fee picker tiles to render, sanity-check that
    // the WS frame actually carried the expected scenario values. ─
    const tiles = page.getByTestId('fee-tile');
    await expect(tiles).toHaveCount(4);
    if (opts.mockFeesAsHigh) {
      // tile index 3 is the fastest tier — should show 100 from the
      // high preset we POSTed.
      await expect(tiles.nth(3)).toContainText('100');
    }

    // ─── User-typed override ─────────────────────────────────────
    const feeRateInput = page.locator(
      '[data-testid="cat21-fee-rate"]',
    ).first();
    await feeRateInput.fill(String(opts.rate));
    await feeRateInput.press('Tab');
    await shot(page, `mr-${opts.scenarioLabel}-02-rate-typed`);

    const mintButton = page.getByTestId('mint-cat-button');
    await expect(mintButton).toBeEnabled();

    // ─── Click Mint, approve Xverse sign popup ───────────────────
    const knownBeforeSign = new Set(context.pages());
    await mintButton.click();
    await approveXverseSignPopup({
      context,
      knownPages: knownBeforeSign,
      label: 'Xverse approvalSign',
      onScreenshot: (p) => shot(p, `mr-${opts.scenarioLabel}-03-sign-popup`),
    });

    // ─── Wait for success alert + extract broadcast txid ─────────
    const successAlert = page.getByTestId('mint-success');
    await expect(successAlert).toBeVisible();
    await shot(page, `mr-${opts.scenarioLabel}-04-success`);
    const successHref = await successAlert.locator('a').first().getAttribute('href');
    const txidMatch = successHref!.match(/\/tx\/([0-9a-f]{64})/);
    expect(txidMatch).not.toBeNull();
    const broadcastTxid = txidMatch![1];

    // ─── Mine confirmation, parse, compute on-chain fee_rate ─────
    const confTip = mineBlocks(1);
    await waitForElectrsSync(confTip);
    const tx = await waitForTxConfirmed(broadcastTxid);
    expect(tx.locktime).toBe(21);
    expect(tx.status.block_hash).toBeTruthy();
    // RBF + output integrity, on every mint round-trip — see test 1's
    // 8a/8b comments for the safety rationale.
    expect(tx.vin.length).toBeGreaterThan(0);
    for (const vin of tx.vin) {
      expect(vin.sequence).toBeGreaterThanOrEqual(0xfffffffe);
    }
    expect(tx.vout.length).toBeGreaterThanOrEqual(1);
    expect(tx.vout[0].value).toBe(546);
    const parsed = Cat21ParserService.parse(tx);
    expect(parsed).not.toBeNull();
    expect(parsed!.type).toBe(DigitalArtifactType.Cat21);
    const vsize = Math.ceil(tx.weight / 4);
    const rate = tx.fee / vsize;
    console.log(`[${opts.scenarioLabel}] fee=${tx.fee} sat, vsize=${vsize} vB, rate=${rate.toFixed(3)} sat/vB (target ${opts.rate})`);

    await page.close();
    return { broadcastTxid, fee: tx.fee, vsize, rate };
  } finally {
    // Always restore the default low preset so the next test sees a
    // predictable stub state.
    if (opts.mockFeesAsHigh) {
      const reset = await fetch(`${FEES_STUB_URL}/admin/fees/reset`, { method: 'POST' });
      if (!reset.ok) throw new Error(`fee stub reset failed: HTTP ${reset.status}`);
    }
  }
}

test('manual override: typing 100 mints a "purple cat" — high rate ends up on-chain', async () => {
  const { rate } = await ordpoolMintAtRate({ rate: 100, scenarioLabel: 'purple' });
  expect(Math.abs(rate - 100)).toBeLessThan(1);
});

test('manual override: typing 1 while the picker suggests 100 (mempool hot) — low rate ends up on-chain', async () => {
  const { rate } = await ordpoolMintAtRate({ rate: 1, scenarioLabel: 'hot-mempool', mockFeesAsHigh: true });
  expect(Math.abs(rate - 1)).toBeLessThan(1);
});

/**
 * A cat in the last sats of the coin that pays a mint goes to the miner as
 * fee: the SDK asks for a box first, and only the tick lets the mint through.
 *
 * `seedCatCoin` with `catOffset` puts a real cat at `valueSats - 546` of a
 * coin at the page's payment address (cat21-ord reports the satpoint). The
 * mint's fee takes the coin's last sats, so the cat leaves with it.
 *
 * Two ways the page reaches such a coin, one test each:
 *   - picked by hand out of a pool where other coins cover (15_000 sats at
 *     10 sat/vB, the SDK's own regtest case);
 *   - as the recommendation, when no other coin covers: 1_000_000 sats at
 *     1000 sat/vB (the field's maximum), a fee no other coin in this lane's
 *     pool covers (each is at most 100_000 sats, checked before the page
 *     reads anything).
 *
 * What each proves: the SDK's sentence above one unticked box, whose
 * statement says the cat goes to the miner, Mint disabled until the tick and
 * enabled after it; the notice does not name the cat again. On chain the mint
 * spends that coin and cat21-ord no longer places the cat on any output of
 * the mint, but where the miner's fee sats go: the coinbase of the block, or
 * ord's null outpoint when that coinbase claims less than ord's block reward.
 */
const NULL_OUTPOINT = `${'0'.repeat(64)}:4294967295`;

async function mintPayingACatToTheMiner(opts: { label: string; valueSats: number; feeRate: string; pickByHand: boolean }): Promise<void> {
  if (!sharedPaymentAddress) throw new Error(SHARED_ADDR_UNSET);
  const paymentAddress = sharedPaymentAddress;

  // ─── 1. A real cat in the coin's last 546 sats ───────────────
  const catOffset = opts.valueSats - 546;
  const catCoin = await seedCatCoin({ ordinalsAddress: paymentAddress, valueSats: opts.valueSats, extras: { catOffset } });
  const coinOutpoint = `${catCoin.txid}:${catCoin.vout}`;
  expect(catCoin.cat.satpoint).toBe(`${coinOutpoint}:${catOffset}`);
  const n = catCoin.cat.catNumber;
  const rare = await rareSatAt(coinOutpoint);
  console.log(`[${opts.label}] Cat #${n} on ${catCoin.cat.satpoint}, landing sat: ${rare ?? 'plain'}`);

  if (!opts.pickByHand) {
    // Premise: no other coin at the address comes near this one, so at the
    // field's maximum rate only this coin covers the mint.
    const others = (await getUtxos(paymentAddress)).filter((u) => `${u.txid}:${u.vout}` !== coinOutpoint);
    console.log(`[${opts.label}] other coins: ${JSON.stringify(others.map((u) => u.value))}`);
    expect(Math.max(0, ...others.map((u) => u.value)), 'every other coin is at most 100_000 sats').toBeLessThanOrEqual(100_000);
  }

  // ─── 2. A fresh page; this coin is read from the real services ──
  const page = await context.newPage();
  await page.route('**/output/*', async (route) => {
    const m = route.request().url().match(/\/output\/([0-9a-f]{64}):(\d+)(?:\?|#|$)/i);
    if (m && `${m[1].toLowerCase()}:${m[2]}` === coinOutpoint.toLowerCase()) { await route.continue(); return; }
    await route.fallback();
  });
  await page.goto(`${FRONTEND_URL}${MINT_PATH}`, { waitUntil: 'domcontentloaded' });
  await reconnectXverse(page, new Set(context.pages()));
  const feeRateInput = page.locator('[data-testid="cat21-fee-rate"]').first();
  await feeRateInput.fill(opts.feeRate);
  await feeRateInput.press('Tab');

  if (opts.pickByHand) {
    await openCoinList(page);
    const row = coinCard(page, coinOutpoint);
    await expect(row).toHaveAttribute('data-bucket', 'assets');
    await row.getByTestId('utxo-row-pick').click();
  }

  // ─── 3. One box, the SDK's words, Mint waits for the tick ──────
  await expect(page.getByTestId('mint-consent-lead')).toHaveText(
    `The coin paying for this mint carries Cat #${n}, which leaves your wallet with this transaction. Confirm it below to use this coin.`,
  );
  await expect(page.getByTestId('mint-consent-statement')).toHaveText([`I know that Cat #${n} goes to the miner as fee and is lost.`]);
  const check = page.getByTestId('mint-consent-check-0');
  await expect(check).not.toBeChecked();
  await expect(page.locator('[data-testid^="mint-consent-check-"]')).toHaveCount(1);
  const info = page.getByTestId('mint-landing-info-line');
  if (rare) {
    await expect(info).toHaveText([`The new cat is minted on ${rare}. The rare sat is not lost: it stays yours and now carries the new cat.`]);
  } else {
    await expect(info).toHaveCount(0);
  }
  await expect(page.locator('[data-testid="funding-asset-notice"]', { hasText: `Cat #${n}` })).toHaveCount(0);
  const mintBtn = page.getByTestId('mint-cat-button');
  await expect(mintBtn).toBeDisabled();
  if (!opts.pickByHand) {
    // Nobody picked: the sentence above names this coin's cat, so the page
    // resolved this coin by itself. Its offer opens the list, where the
    // coin's row carries the same sentence as a mark to confirm.
    await page.getByTestId('funding-refusal-choose-coin').click();
    await expect(page.getByTestId('coin-list')).toBeVisible();
    const row = coinCard(page, coinOutpoint);
    const mark = row.getByTestId('utxo-landing-mark');
    await expect(mark).toHaveText(`The coin paying for this mint carries Cat #${n}, which leaves your wallet with this transaction. Confirm it below to use this coin.`);
    await expect(mark).toHaveAttribute('data-kind', 'confirm');
    console.log(`[${opts.label}] row labels: ${JSON.stringify(await row.locator('[data-testid^="utxo-recommended"], [data-testid^="utxo-best-fit"]').allInnerTexts())}`);
  }
  await shot(page, `${opts.label}-01-box-unticked`);

  await check.check();
  await expect(mintBtn).toBeEnabled();
  await shot(page, `${opts.label}-02-box-ticked`);

  // ─── 4. Mint, then read where the cat went ──────────────────────
  const knownBeforeSign = new Set(context.pages());
  await mintBtn.click();
  await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: `Xverse ${opts.label} sign` });
  const success = page.getByTestId('mint-success');
  await expect(success).toBeVisible();
  const href = await success.locator('a').first().getAttribute('href');
  const txidMatch = href?.match(/\/tx\/([0-9a-f]{64})/);
  if (!txidMatch) throw new Error(`mint success links no tx: ${href}`);
  const mintTxid = txidMatch[1];

  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  const mintTx = await waitForTxConfirmed(mintTxid);
  await waitForOrdSync(tip);
  expect(mintTx.vin.map((v: { txid: string; vout: number }) => `${v.txid}:${v.vout}`)).toContain(coinOutpoint);
  const minted = mintTx.vout.reduce((sum: number, o: { value: number }) => sum + o.value, 0);
  console.log(`[${opts.label}] mint ${mintTxid} fee=${opts.valueSats - minted} (inputs beyond this coin: ${mintTx.vin.length - 1})`);
  // Where ord puts a fee sat: on the coinbase of the block that mined the
  // mint, when that coinbase claims at least ord's block reward; past it on
  // the null outpoint otherwise. ord takes the reward from the mainnet
  // schedule (`Height::subsidy`, 50 BTC below height 210 000) on every
  // network, and regtest halves every 150 blocks, so which one applies
  // follows the height of this block; ordpool-sdk 282ddbe9 reads it the same way.
  const blockHash = mintTx.status.block_hash;
  if (!blockHash) throw new Error(`mint ${mintTxid} has no block after confirmation`);
  const block = JSON.parse(rpc('getblock', blockHash, '2')) as { height: number; tx: { txid: string; vout: { value: number }[] }[] };
  const coinbase = block.tx[0];
  const coinbaseSats = Math.round(coinbase.vout.reduce((sum, o) => sum + o.value, 0) * 1e8);
  const ordReward = block.height < 210_000 ? 5_000_000_000 : null;
  if (ordReward === null) throw new Error(`regtest block ${block.height} is past ord's first halving; this cell reads the reward below it`);
  const expectedOutput = coinbaseSats < ordReward ? NULL_OUTPOINT : `${coinbase.txid}:0`;
  console.log(`[${opts.label}] block ${block.height} coinbase ${coinbaseSats} sat, ord reward ${ordReward}: fee cat expected on ${expectedOutput}`);
  const placed = await getOrdInscription(catCoin.cat.id);
  expect(placed.satpoint?.split(':').slice(0, 2).join(':'), `Cat #${n} after the mint`).toBe(expectedOutput);
  for (let vout = 0; vout < mintTx.vout.length; vout++) {
    expect(await getCat21OrdOutputCats(`${mintTxid}:${vout}`)).not.toContain(catCoin.cat.id);
  }
  await shot(page, `${opts.label}-03-minted`);
}

test('a cat in the last sats of a coin picked by hand goes to the miner: one box, Mint only after the tick', async () => {
  await mintPayingACatToTheMiner({ label: 'fee-cat-picked', valueSats: 15_000, feeRate: '10', pickByHand: true });
});

test('a cat in the last sats of the only covering coin, the recommendation: one box, Mint only after the tick', async () => {
  await mintPayingACatToTheMiner({ label: 'fee-cat-recommended', valueSats: 1_000_000, feeRate: '1000', pickByHand: false });
});
