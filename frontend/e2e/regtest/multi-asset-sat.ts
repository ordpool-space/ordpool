import { expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
  cat21OrdKeyOfMint,
  getOrdInscription,
  rpc,
  waitForOrdStockInscription,
  waitForOrdStockSync,
  waitForOrdSync,
  regtestServiceUrls,
} from 'ordpool-sdk/e2e';

/**
 * An /inscribe reveal carries nLockTime=21, so its first output's first sat
 * holds the inscription (stock ord) and the reveal's cat (cat21-ord). The
 * commit carries nLockTime=21 too; its cat sits on the first sat of the commit
 * output the reveal spends, which flows to the reveal's first output. The sat
 * therefore starts life with several assets. This reads both ords and returns
 * what each says sits on the reveal's first output.
 */
export interface MultiAssetSat {
  sat: number;
  inscriptionId: string;
  /** cat21-ord's keys (`<mint txid>i0`) for the cats on `<reveal>:0`, as its /output lists them */
  cat21OrdKeys: string[];
  catNumbers: number[];
}

async function ordJson<T>(base: string, path: string): Promise<T> {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${base}${path} answered ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

async function ordText(base: string, p: string): Promise<string> {
  const res = await fetch(`${base}${p}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${base}${p} answered ${res.status}: ${await res.text()}`);
  return res.text();
}

/**
 * Writes the raw answers the page's coin scanner (`UtxoContentScanner`) reads
 * for `<reveal>:0`: ord's and cat21-ord's `/output`, and cat21-ord's
 * `/inscription/<cat>` for each cat number. A jsdom spec of the coin card
 * replays them, so its input is what the real indexers answered.
 */
async function captureScanAnswers(label: string, revealTxId: string, cat21OrdKeys: string[]): Promise<void> {
  const { ordStock, ord } = regtestServiceUrls();
  const outpoint = `${revealTxId}:0`;
  const capture = {
    source: `ordpool frontend/e2e/regtest/multi-asset-sat.ts, ${label} spec`,
    run: process.env.GITHUB_RUN_ID ?? null,
    capturedAt: new Date().toISOString(),
    outpoint,
    ordOutput: await ordText(ordStock, `/output/${outpoint}`),
    cat21OrdOutput: await ordText(ord, `/output/${outpoint}`),
    cat21OrdInscriptions: Object.fromEntries(await Promise.all(cat21OrdKeys.map(async (id) => [id, await ordText(ord, `/inscription/${id}`)] as const))),
  };
  const dir = path.resolve(__dirname, '../../test-results/multi-asset-sat');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${label}-scan-answers.json`), JSON.stringify(capture, null, 2));
}

export async function readMultiAssetSat(commitTxId: string, revealTxId: string, captureLabel?: string): Promise<MultiAssetSat> {
  const tip = Number(rpc('getblockcount').trim());
  await waitForOrdStockSync(tip);
  await waitForOrdSync(tip);
  const { ordStock, ord } = regtestServiceUrls();

  // stock ord: the inscription and its sat
  const inscriptionId = `${revealTxId}i0`;
  await waitForOrdStockInscription(inscriptionId);
  const inscription = await ordJson<{ sat: number | null; satpoint: string }>(ordStock, `/inscription/${inscriptionId}`);
  expect(inscription.satpoint).toBe(`${revealTxId}:0:0`);
  expect(typeof inscription.sat).toBe('number');
  const sat = inscription.sat as number;

  // cat21-ord: the reveal's cat sits on the very same sat
  const revealCat = await getOrdInscription(cat21OrdKeyOfMint(revealTxId));
  expect(revealCat.satpoint).toBe(`${revealTxId}:0:0`);
  expect(revealCat.sat).toBe(sat);

  // the commit's cat flowed with the commit output into the reveal's first sat
  const commitCat = await getOrdInscription(cat21OrdKeyOfMint(commitTxId));
  expect(commitCat.satpoint).toBe(`${revealTxId}:0:0`);
  expect(commitCat.sat).toBe(sat);

  // what each ord lists for the output, the view a funding scan reads
  const stockOutput = await ordJson<{ inscriptions: string[] }>(ordStock, `/output/${revealTxId}:0`);
  expect(stockOutput.inscriptions).toEqual([inscriptionId]);
  const catOutput = await ordJson<{ cats: string[] }>(ord, `/output/${revealTxId}:0`);
  expect([...catOutput.cats].sort()).toEqual([cat21OrdKeyOfMint(commitTxId), cat21OrdKeyOfMint(revealTxId)].sort());

  if (captureLabel) { await captureScanAnswers(captureLabel, revealTxId, catOutput.cats); }

  return {
    sat,
    inscriptionId,
    cat21OrdKeys: catOutput.cats,
    catNumbers: [commitCat.number, revealCat.number].sort((a, b) => a - b),
  };
}
