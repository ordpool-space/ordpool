/**
 * @test-kind e2e
 * Real:   the frontend built with `ng build` (environment.ts patched to localhost URLs, Network.Regtest) and served statically, bitcoind + ordpool-electrs (SDK consumer-environment), cat21-ord, ord-stock, a real parent inscription on the Xverse ordinals address (seedDirtyCoin 'inscription', ord wallet inscribe), Xverse 2.3.2 (.crx, vault seeded by the SDK global-setup)
 * Faked:  on the transaction page, what the slot has no server for: the ordpool backend's pools, blocks, CPFP, RBF and timestamp answers and the preview of the content; Xverse's vendor backend -> installXverseOfflineRoutes (ordpool-sdk, captured); ordpool-backend and the cat21-indexer backend: the SDK's e2e/regtest/fees-electrs-stub.mjs stands in for both (hand-set fees with /admin/fees presets, a one-frame /api/v1/ws snapshot, empty /api/status and /api/cats, /api/* proxied to electrs)
 * Proves: a batch inscribed by click on /inscribe with a parent id is the parent's child at stock ord (/r/children of the parent, the child's parents), the reveal spends the parent and returns it to the ordinals address with its value, and the wallet signs twice; the transaction page calls that parent a parent, and the same id named by an inscription that did not move it a claim
 */
/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';
import { encodeParentInscriptionId, Network, ORD_TAGS, toScureNetwork } from 'ordpool-sdk';

import {
  approveXverseSignPopup,
  fundCommonSats,
  getTx,
  installContextErrorGuard,
  installXverseOfflineRoutes,
  launchWalletContext,
  mineBlocks,
  regtestServiceUrls,
  rpc,
  seedDirtyCoin,
  waitForElectrsSync,
  waitForOrdStockSync,
  waitForTxConfirmed,
  waitForUtxoAt,
} from 'ordpool-sdk/e2e';
import { serveInscriptionAssets } from '../shared/inscription-assets';
import { readOrdinalsAddress, readPaymentAddress } from './payment-address';
import { openConnectedXverse, reloadConnectedXverse, unlockXverse } from './xverse-page';

/**
 * Matrix row 15 (asset-safety test matrix), the batch variant: /inscribe's
 * batch mode takes parent ids (ord --parent). The reveal spends each parent
 * and hands it back, so the parent stays where it was, worth what it was, and
 * stock ord records the new inscription as its child.
 *
 * CI-only (unverified .crx). See `playwright.regtest.config.ts`.
 */

const FUND_AMOUNT_BTC = 0.001;
const PARENT_COIN_SATS = 10_000;
const FIXTURE_PATH = path.resolve(__dirname, 'fixtures/inscribe-probe.svg');

const SDK_E2E_DIR = path.resolve(__dirname, '../../node_modules/ordpool-sdk/e2e');
const EXT_PATH = process.env.XVERSE_EXT_PATH ?? path.join(SDK_E2E_DIR, 'extensions/xverse');
const SEED_USER_DATA_DIR =
  process.env.XVERSE_SEED_USER_DATA_DIR
  ?? path.resolve(__dirname, '../../test-results/xverse-seed-user-data-dir');
const RESULTS_DIR = path.resolve(__dirname, '../../test-results');

let context: BrowserContext;
/** The child the first test inscribes, for the second one. */
let inscribed: { parentId: string; childTxid: string };

test.describe.configure({ mode: 'serial' });

async function shot(p: Page, name: string): Promise<void> {
  if (p.isClosed()) return;
  await p.screenshot({ path: path.resolve(RESULTS_DIR, `inscribe-parent-child-${name}.png`), fullPage: true });
}

async function stockOrd<T>(p: string): Promise<T> {
  const res = await fetch(`${regtestServiceUrls().ordStock}${p}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`stock ord ${p} answered ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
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

  const workingDir = `${SEED_USER_DATA_DIR}.parent-child-${process.pid}-${Date.now()}`;
  fs.cpSync(SEED_USER_DATA_DIR, workingDir, { recursive: true });
  for (const stale of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.rmSync(path.join(workingDir, stale), { force: true });
  context = await launchWalletContext({ wallet: 'xverse', extensionPath: EXT_PATH, userDataDir: workingDir });
  await installXverseOfflineRoutes(context);
  errorGuard = installContextErrorGuard(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await unlockXverse(context, worker.url().split('/')[2]);
});

test.afterAll(async () => {
  await context?.close();
});

test('batch with a parent: the parent returns to its address with its value, stock ord lists the child under /r/children (xverse)', async () => {
  const page = await openConnectedXverse(context, '/inscribe');
  const paymentAddress = await readPaymentAddress(page);
  const ordinalsAddress = await readOrdinalsAddress(page);
  console.log(`[parent-child] payment=${paymentAddress} ordinals=${ordinalsAddress}`);

  // ─── A real parent on the ordinals address, a funding coin on the payment address ───
  const parent = await seedDirtyCoin({ asset: 'inscription', address: ordinalsAddress, valueSats: PARENT_COIN_SATS });
  const parentId = parent.assetId;
  await fundCommonSats(paymentAddress, FUND_AMOUNT_BTC);
  console.log(`[parent-child] parent ${parentId} on ${parent.txid}:${parent.vout} (${parent.value} sat)`);

  await reloadConnectedXverse(context, page);

  // ─── Batch mode, one file, the parent id ───
  await page.getByTestId('inscribe-mode-batch').click();
  await page.setInputFiles('[data-testid="inscribe-batch-input"]', FIXTURE_PATH);
  await expect(page.getByTestId('inscribe-batch-row-0')).toBeVisible();
  await page.getByTestId('inscribe-batch-parent-add').click();
  await page.getByTestId('inscribe-batch-parent-id-0').fill(parentId);
  const resolved = page.getByTestId('inscribe-batch-parents-resolved');
  // The id is shortened in the middle, the tooltip and the link carry the whole one.
  const shownParent = resolved.getByTestId('inscribe-batch-parent-id');
  await expect(shownParent).toHaveText(`${parentId.slice(0, 8)}\u2026${parentId.slice(-8)}`);
  await expect(shownParent).toHaveAttribute('title', parentId);
  await expect(shownParent).toHaveAttribute('href', new RegExp(`/tx/${parentId.split('i')[0]}$`));
  await expect(resolved).toContainText('returns to itself');
  const fee = page.locator('[data-testid="inscribe-fee-rate"]');
  await fee.fill('1');
  await fee.press('Tab');
  await shot(page, '01-batch-with-parent');

  // ─── Inscribe by click: the wallet signs the funding, then the parent input ───
  const button = page.getByTestId('inscribe-btn');
  await expect(button).toBeEnabled();
  const knownBeforeSign = new Set(context.pages());
  await button.click();
  const first = await approveXverseSignPopup({ context, knownPages: knownBeforeSign, label: 'Xverse sign 1 of 2' });
  await approveXverseSignPopup({ context, knownPages: new Set([...knownBeforeSign, first]), label: 'Xverse sign 2 of 2' });
  await expect(page.getByTestId('inscribe-success')).toBeVisible();
  const revealTxId = await page.getByTestId('inscribe-reveal-txid').getAttribute('title');
  expect(revealTxId).toMatch(/^[0-9a-f]{64}$/);
  const reveal = revealTxId as string;
  // The pair the wallet signed twice for is kept in the browser until it confirms.
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('ordpool-wallet-history-regtest') ?? '[]') as { reveal: { txid: string }; inscriptionIds: string[] }[]);
  expect(kept.map((r) => [r.reveal.txid, r.inscriptionIds])).toContainEqual([reveal, [`${reveal}i0`]]);
  await waitForElectrsSync(mineBlocks(1));
  await waitForTxConfirmed(reveal);
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  await shot(page, '02-success');

  // ─── The reveal spends the parent ───
  const revealTx = await getTx(reveal) as unknown as { vin: Array<{ txid: string; vout: number }> };
  expect(revealTx.vin.map((i) => `${i.txid}:${i.vout}`)).toContain(`${parent.txid}:${parent.vout}`);

  // ─── stock ord: the child is the parent's child ───
  const childId = `${reveal}i0`;
  const children = await stockOrd<{ ids: string[] }>(`/r/children/${parentId}`);
  expect(children.ids).toContain(childId);
  const child = await stockOrd<{ parents: string[] }>(`/inscription/${childId}`);
  expect(child.parents).toEqual([parentId]);

  // ─── The parent came back: on an output of the reveal, at the ordinals address, same value ───
  const parentNow = await stockOrd<{ satpoint: string; address: string; value: number }>(`/inscription/${parentId}`);
  console.log(`[parent-child] parent now ${parentNow.satpoint} at ${parentNow.address} (${parentNow.value} sat)`);
  expect(parentNow.satpoint.startsWith(`${reveal}:`)).toBe(true);
  expect(parentNow.satpoint.endsWith(':0')).toBe(true);
  expect(parentNow.address).toBe(ordinalsAddress);
  expect(parentNow.value).toBe(parent.value);
  inscribed = { parentId, childTxid: reveal };
});

/**
 * A text inscription that names `parentId` in its parent field and does not
 * move it. The SDK refuses to build one, so the envelope is written here; its
 * leaf ends in OP_TRUE and needs no signature.
 */
async function inscribeClaiming(parentId: string): Promise<string> {
  const text = (t: string): Uint8Array => new TextEncoder().encode(t);
  const network = toScureNetwork(Network.Regtest);
  const leaf = btc.Script.encode([
    'OP_0', 'IF', text('ord'),
    new Uint8Array([ORD_TAGS.content_type]), text('text/plain;charset=utf-8'),
    new Uint8Array([ORD_TAGS.parent]), encodeParentInscriptionId(parentId),
    'OP_0', text('names a parent'), 'ENDIF', 'OP_1',
  ]);
  const key = (): Uint8Array => schnorr.getPublicKey(schnorr.utils.randomPrivateKey());
  const commit = btc.p2tr(key(), { script: leaf }, network, true);
  const address = commit.address!; // why: p2tr of a valid x-only key always has an address
  rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', address, '0.0001');
  await waitForElectrsSync(mineBlocks(1));
  const coin = await waitForUtxoAt(address, 10_000);
  const reveal = new btc.Transaction({ allowUnknownInputs: true });
  reveal.addOutputAddress(btc.p2tr(key(), undefined, network).address!, 9_000n, network); // why: as above
  const controlBlock = btc.TaprootControlBlock.encode(commit.tapLeafScript![0][0]); // why: the payment above has exactly this one leaf
  reveal.addInput({ txid: coin.txid, index: coin.vout, finalScriptWitness: [leaf, controlBlock] });
  const txid = rpc('sendrawtransaction', reveal.hex).trim();
  await waitForElectrsSync(mineBlocks(1));
  await waitForTxConfirmed(txid);
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  return txid;
}

test('the transaction page: a parent ord lists is a parent, the same id merely named is a claim', async () => {
  const { parentId, childTxid } = inscribed;
  const claimTxid = await inscribeClaiming(parentId);

  // What the page asks stock ord: the listed parents, none for the claim, 404 for an unknown inscription.
  expect(await stockOrd(`/r/parents/${childTxid}i0`)).toMatchObject({ ids: [parentId], more: false });
  expect(await stockOrd(`/r/parents/${childTxid}i0/1`)).toMatchObject({ ids: [], more: false });
  expect(await stockOrd(`/r/parents/${claimTxid}i0`)).toMatchObject({ ids: [], more: false });
  expect((await fetch(`${regtestServiceUrls().ordStock}/r/parents/${'0'.repeat(64)}i0`, { headers: { Accept: 'application/json' } })).status).toBe(404);

  const page = await context.newPage();
  // Shapes of api.ordpool.space, 2026-12-25.
  const answers: [RegExp, unknown][] = [
    [/\/api\/v1\/mining\/pools\/1m$/, { pools: [], blockCount: 0, lastEstimatedHashrate: 0 }],
    [/\/api\/v1\/blocks\/\d+$/, []],
    [/\/api\/v1\/block\/[0-9a-f]{64}$/, { extras: { pool: { id: 0, name: 'Unknown', slug: 'unknown' } } }],
    [/\/api\/v1\/cpfp\/[0-9a-f]{64}$/, { ancestors: [] }],
    [/\/api\/v1\/tx\/[0-9a-f]{64}\/rbf$/, { replacements: null, replaces: null }],
    [/\/api\/v1\/ordpool\/ots\/tx\/[0-9a-f]{64}$/, { found: false }],
  ];
  for (const [url, json] of answers) { await page.route(url, (r) => r.fulfill({ json })); }
  await page.route(/\/preview\//, (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await serveInscriptionAssets(page);

  for (const [txid, shown, absent, label] of [
    [childTxid, 'parents-listed', 'parents-claimed', 'Parent Inscription'],
    [claimTxid, 'parents-claimed', 'parents-listed', 'Claims parent (not verified)'],
  ]) {
    // The page shows one artifact at a time, and the reveal with nLockTime=21 mints a cat besides the inscription.
    await page.goto(`${regtestServiceUrls().app}/tx/${txid}?artifact=${txid}i0`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(shown).getByTestId('parents-label')).toHaveText(label);
    await expect(page.getByTestId(shown).locator('a[title]')).toHaveAttribute('title', parentId);
    await expect(page.getByTestId(absent)).toHaveCount(0);
    await shot(page, shown);
  }
  await page.close();
});
