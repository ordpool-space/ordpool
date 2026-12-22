/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock, a real cat (seedDirtyCoin 'cat', an nLockTime=21 mint) and a real inscription (seedDirtyCoin 'inscription', ord wallet inscribe) on the Xverse ordinals address, Xverse 2.3.2 (.crx, vault seeded by the SDK global-setup)
 * Faked:  Xverse's vendor backend -> installXverseOfflineRoutes (ordpool-sdk, captured); ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs)
 * Proves: on a wallet with a separate payment address, the cat coin and the inscription coin of the ordinals address are never offered as funding, on /inscribe and on /cat21-mint; after a real inscribe and a real mint, both coins are unspent at the ordinals address with their value, and stock ord and cat21-ord still place the inscription and the cat on them
 */
/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  approvalGate,
  approveXverseSignPopup,
  fundCommonSats,
  getOrdInscription,
  getTx,
  getUtxos,
  installContextErrorGuard,
  installXverseOfflineRoutes,
  launchWalletContext,
  mineBlocks,
  PASSWORD_BY_WALLET,
  raceApprovalPopup,
  regtestServiceUrls,
  rpc,
  seedDirtyCoin,
  waitForApprovalPopup,
  waitForElectrsSync,
  waitForOrdStockSync,
  waitForOrdSync,
  waitForTxConfirmed,
} from 'ordpool-sdk/e2e';
import { connectedWalletButton, readOrdinalsAddress, readPaymentAddress } from './payment-address';
import { openCoinList } from './coin-list';

/**
 * Matrix row 12 (asset-safety test matrix): a wallet with a separate payment
 * address funds from that address only. The coins of its ordinals address
 * (cats, inscriptions) are never funding candidates, so the funding cases of a
 * one-address wallet (rows 8 to 11) cannot arise here. This proves it by click
 * on both pages that spend: the coin list names neither coin, the action is
 * broadcast, and afterwards both coins are untouched on chain and at both ords.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FRONTEND_URL = regtestServiceUrls().app;
const FUND_AMOUNT_BTC = 0.001;
// Small enough that an unguarded smallest-covering pick would take them over
// the funding coin: the cases the guard exists for.
const ASSET_COIN_SATS = 10_000;
const FIXTURE_PATH = path.resolve(__dirname, 'fixtures/inscribe-probe.svg');

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.XVERSE_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/xverse');
const SEED_USER_DATA_DIR =
  process.env.XVERSE_SEED_USER_DATA_DIR
  ?? path.resolve(__dirname, '../../test-results/xverse-seed-user-data-dir');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
let extensionId: string;

/** The two coins of the ordinals address, seeded by the first test. */
interface AssetCoin { outpoint: string; value: number; assetId: string }
let cat: AssetCoin;
let inscription: AssetCoin;
let ordinalsAddress: string;

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({ path: path.resolve(RESULTS_DIR, `separate-address-never-funding-${name}.png`), fullPage: true });
}

const xverseConnectApproval = approvalGate({
  url: /^chrome-extension:\/\//,
  control: (p) => p.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first(),
});

/** Approve Xverse's connect popup; after a reload only if Xverse opens one. */
async function approveXverseConnect(page: Page, knownPages: Set<Page>, reloaded: boolean): Promise<void> {
  let popup: Page;
  if (reloaded) {
    const race = await raceApprovalPopup({ context, knownPages, isApproval: xverseConnectApproval, noPopupState: connectedWalletButton(page) });
    if (race.outcome === 'no-popup') return;
    popup = race.page;
  } else {
    popup = await waitForApprovalPopup({ context, knownPages, isApproval: xverseConnectApproval });
  }
  await popup.getByRole('button', { name: /^(connect|approve|confirm|allow)$/i }).first().click();
  await expect(connectedWalletButton(page)).toBeVisible();
  await popup.close();
}

/** Open `pagePath` and connect Xverse by click. */
async function openConnected(pagePath: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${FRONTEND_URL}${pagePath}`, { waitUntil: 'domcontentloaded' });
  const known = new Set(context.pages());
  const restored = connectedWalletButton(page);
  const trigger = page.getByTestId('connect-wallet-trigger').first();
  await expect(restored.or(trigger)).toBeVisible();
  if (await trigger.isVisible()) {
    await trigger.click();
    await page.getByTestId('wallet-connect-xverse').click();
    await approveXverseConnect(page, known, false);
  }
  return page;
}

/** The outpoints the open coin list offers. */
async function offeredOutpoints(page: Page): Promise<string[]> {
  await openCoinList(page);
  const titles = await page.getByTestId('utxo-row-outpoint').evaluateAll((els) => els.map((e) => e.getAttribute('title') ?? ''));
  expect(titles.length, 'the coin list offers the funding coin').toBeGreaterThan(0);
  return titles;
}

/**
 * Neither asset coin is an input of `spentBy` (null: no action yet), both are
 * unspent at the ordinals address with their value, and
 * each ord still places its asset on them: stock ord the inscription, cat21-ord
 * the cat (at offset 0 of the coin, as seeded).
 */
async function assertAssetCoinsUntouched(spentBy: string | null): Promise<void> {
  const tip = Number(rpc('getblockcount').trim());
  await waitForOrdStockSync(tip);
  await waitForOrdSync(tip);
  if (spentBy !== null) {
    const spent = await getTx(spentBy) as unknown as { vin: Array<{ txid: string; vout: number }> };
    const inputs = spent.vin.map((i) => `${i.txid}:${i.vout}`);
    expect(inputs, `${spentBy} spends neither asset coin`).not.toContain(cat.outpoint);
    expect(inputs, `${spentBy} spends neither asset coin`).not.toContain(inscription.outpoint);
  }

  const unspent = (await getUtxos(ordinalsAddress)).map((u) => ({ outpoint: `${u.txid}:${u.vout}`, value: u.value }));
  expect(unspent).toContainEqual({ outpoint: cat.outpoint, value: cat.value });
  expect(unspent).toContainEqual({ outpoint: inscription.outpoint, value: inscription.value });

  const { ordStock } = regtestServiceUrls();
  const res = await fetch(`${ordStock}/inscription/${inscription.assetId}`, { headers: { Accept: 'application/json' } });
  expect(res.ok).toBe(true);
  const stock = await res.json() as { satpoint: string; address: string };
  expect({ satpoint: stock.satpoint, address: stock.address }).toEqual({ satpoint: `${inscription.outpoint}:0`, address: ordinalsAddress });
  const catRecord = await getOrdInscription(cat.assetId);
  expect(catRecord.satpoint).toBe(`${cat.outpoint}:0`);
}

let errorGuard: ReturnType<typeof installContextErrorGuard> | undefined;

test.afterEach(() => {
  if (!errorGuard) throw new Error('browser-error guard was never installed');
  errorGuard.assertClean();
});

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) throw new Error(`Xverse extension not unpacked at ${EXT_PATH}.`);
  if (!fs.existsSync(path.join(SEED_USER_DATA_DIR, 'Default'))) throw new Error(`Xverse seed user-data-dir missing at ${SEED_USER_DATA_DIR}.`);
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) throw new Error(`regtest tip is ${tip} (<101). bootstrap should have mined past maturity.`);

  const workingDir = `${SEED_USER_DATA_DIR}.never-funding-${process.pid}-${Date.now()}`;
  fs.cpSync(SEED_USER_DATA_DIR, workingDir, { recursive: true });
  for (const stale of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.rmSync(path.join(workingDir, stale), { force: true });
  context = await launchWalletContext({ wallet: 'xverse', extensionPath: EXT_PATH, userDataDir: workingDir });
  await installXverseOfflineRoutes(context);
  errorGuard = installContextErrorGuard(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  // Unlock the vault.
  const primer = await context.newPage();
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
  await primer.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('/inscribe: the cat and inscription coins of the ordinals address are never offered as funding, and survive the inscribe (xverse)', async () => {
  const page = await openConnected('/inscribe');
  const paymentAddress = await readPaymentAddress(page);
  ordinalsAddress = await readOrdinalsAddress(page);
  console.log(`[never-funding] payment=${paymentAddress} ordinals=${ordinalsAddress}`);
  expect(paymentAddress).not.toBe(ordinalsAddress);

  // ─── Seed a cat and an inscription on the ordinals address, fund the payment address ───
  const c = await seedDirtyCoin({ asset: 'cat', address: ordinalsAddress, valueSats: ASSET_COIN_SATS });
  const i = await seedDirtyCoin({ asset: 'inscription', address: ordinalsAddress, valueSats: ASSET_COIN_SATS });
  cat = { outpoint: `${c.txid}:${c.vout}`, value: c.value, assetId: c.assetId };
  inscription = { outpoint: `${i.txid}:${i.vout}`, value: i.value, assetId: i.assetId };
  await fundCommonSats(paymentAddress, FUND_AMOUNT_BTC);
  console.log(`[never-funding] cat ${cat.outpoint} (${cat.assetId}), inscription ${inscription.outpoint} (${inscription.assetId})`);
  // Premise: both coins exist where the guard must ignore them.
  await assertAssetCoinsUntouched(null);

  const known = new Set(context.pages());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await approveXverseConnect(page, known, true);
  await page.setInputFiles('[data-testid="inscribe-file-input"]', FIXTURE_PATH);
  const fee = page.locator('[data-testid="inscribe-fee-rate"]');
  await fee.fill('1');
  await fee.press('Tab');

  // ─── The coin list offers neither coin ───
  const offered = await offeredOutpoints(page);
  console.log(`[never-funding] /inscribe offers ${offered.join(', ')}`);
  expect(offered).not.toContain(cat.outpoint);
  expect(offered).not.toContain(inscription.outpoint);
  await shot(page, '01-inscribe-coin-list');

  // ─── Inscribe by click, then check the chain and both ords ───
  const button = page.getByTestId('inscribe-btn');
  await expect(button).toBeEnabled();
  const knownBeforeSign = new Set(context.pages());
  await button.click();
  await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: 'Xverse approvalSign' });
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  const commitTxId = await page.getByTestId('inscribe-commit-txid').getAttribute('title');
  expect(commitTxId).toMatch(/^[0-9a-f]{64}$/);
  await waitForElectrsSync(mineBlocks(1));
  await waitForTxConfirmed(commitTxId as string);
  await assertAssetCoinsUntouched(commitTxId as string);
  await shot(page, '02-inscribe-success');
  await page.close();
});

test('/cat21-mint: the cat and inscription coins of the ordinals address are never offered as funding, and survive the mint (xverse)', async () => {
  const page = await openConnected('/cat21-mint');
  const fee = page.locator('[data-testid="cat21-fee-rate"]').first();
  await fee.fill('1');
  await fee.press('Tab');

  const offered = await offeredOutpoints(page);
  console.log(`[never-funding] /cat21-mint offers ${offered.join(', ')}`);
  expect(offered).not.toContain(cat.outpoint);
  expect(offered).not.toContain(inscription.outpoint);
  await shot(page, '03-mint-coin-list');

  const button = page.getByTestId('mint-cat-button');
  await expect(button).toBeEnabled();
  const knownBeforeSign = new Set(context.pages());
  await button.click();
  await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: 'Xverse approvalSign' });
  const success = page.getByTestId('mint-success');
  await expect(success).toBeVisible();
  const href = await success.locator('a').first().getAttribute('href');
  const mintTxId = href?.match(/\/tx\/([0-9a-f]{64})/)?.[1];
  expect(mintTxId).toMatch(/^[0-9a-f]{64}$/);
  await waitForElectrsSync(mineBlocks(1));
  await waitForTxConfirmed(mintTxId as string);
  await assertAssetCoinsUntouched(mintTxId as string);
  await shot(page, '04-mint-success');
  await page.close();
});
