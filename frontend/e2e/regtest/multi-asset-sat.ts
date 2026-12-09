import { expect } from '@playwright/test';
import {
  catInscriptionId,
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
  /** cat21-ord's cats on `<reveal>:0`, as its /output lists them */
  catIds: string[];
  catNumbers: number[];
}

async function ordJson<T>(base: string, path: string): Promise<T> {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${base}${path} answered ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

export async function readMultiAssetSat(commitTxId: string, revealTxId: string): Promise<MultiAssetSat> {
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
  const revealCat = await getOrdInscription(catInscriptionId(revealTxId));
  expect(revealCat.satpoint).toBe(`${revealTxId}:0:0`);
  expect(revealCat.sat).toBe(sat);

  // the commit's cat flowed with the commit output into the reveal's first sat
  const commitCat = await getOrdInscription(catInscriptionId(commitTxId));
  expect(commitCat.satpoint).toBe(`${revealTxId}:0:0`);
  expect(commitCat.sat).toBe(sat);

  // what each ord lists for the output, the view a funding scan reads
  const stockOutput = await ordJson<{ inscriptions: string[] }>(ordStock, `/output/${revealTxId}:0`);
  expect(stockOutput.inscriptions).toEqual([inscriptionId]);
  const catOutput = await ordJson<{ cats: string[] }>(ord, `/output/${revealTxId}:0`);
  expect([...catOutput.cats].sort()).toEqual([catInscriptionId(commitTxId), catInscriptionId(revealTxId)].sort());

  return {
    sat,
    inscriptionId,
    catIds: catOutput.cats,
    catNumbers: [commitCat.number, revealCat.number].sort((a, b) => a - b),
  };
}
