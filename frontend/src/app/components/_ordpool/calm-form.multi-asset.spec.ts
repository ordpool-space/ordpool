import { firstValueFrom } from 'rxjs';
import { Cat21SdkConfig, Network, TxnOutput, UtxoContentScanner, bucketOf } from 'ordpool-sdk';

import { contentScanFor } from '@app/services/ordinals/sdk-tokens';

import { CoinRow, coinCardOf, coinLineTestId } from './calm-form';

/**
 * The coin card of a coin whose one sat carries an inscription and two cats,
 * as the funding list on /inscribe and /mint renders it.
 *
 * Input: the answers ord and cat21-ord gave for the reveal coin of a real
 * regtest /inscribe (Unisat spec, run 48277929513, 2026-12-09), replayed into
 * the real `UtxoContentScanner`. The card is built by `coinCardOf`, and each
 * line's test id by `coinLineTestId`, the two functions the template binds.
 */

interface Capture { outpoint: string; ordOutput: string; cat21OrdOutput: string; cat21OrdInscriptions: Record<string, string> }
// eslint-disable-next-line @typescript-eslint/no-var-requires
const capture: Capture = require('./fixtures/multi-asset-coin.regtest.json');

const ORD = 'http://ord.test';
const CAT21_ORD = 'http://cat21-ord.test';
const { outpoint } = capture;
const [txid, vout] = outpoint.split(':');

const answers = new Map<string, string>([
  [`${ORD}/output/${outpoint}`, capture.ordOutput],
  [`${CAT21_ORD}/output/${outpoint}`, capture.cat21OrdOutput],
  ...Object.entries(capture.cat21OrdInscriptions)
    .map(([id, body]) => [`${CAT21_ORD}/inscription/${id}`, body] as [string, string]),
]);

const inscriptionIds: string[] = JSON.parse(capture.ordOutput).inscriptions;
const cats = Object.values(capture.cat21OrdInscriptions)
  .map((body) => JSON.parse(body) as { id: string; number: number })
  .sort((a, b) => a.number - b.number);

describe('coin card for a coin carrying an inscription and two cats (captured regtest answers)', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    // jsdom has no fetch; every URL the scanner asks must be a captured answer.
    globalThis.fetch = jest.fn(async (url: string) => {
      const body = answers.get(String(url));
      if (body === undefined) { throw new Error(`no captured answer for ${url}`); }
      return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  it('names the inscription and both cats, each linked, the cats by number and never by a key', async () => {
    // Captured regtest answers, so the scan runs for regtest (it refuses an ord address from another network).
    const scanner = new UtxoContentScanner({ ordApiUrl: ORD, cat21OrdApiUrl: CAT21_ORD, contentScan: contentScanFor(Network.Regtest) } as Cat21SdkConfig);
    const scan = await firstValueFrom(scanner.scan(outpoint));
    expect(scan.kind).toBe('scanned-with-assets');

    const row: CoinRow = {
      paymentOutput: { txid, vout: Number(vout), value: 546, status: { confirmed: true } } as TxnOutput,
      scan,
      bucket: bucketOf(scan),
      available: true,
    };
    const card = coinCardOf(row, { feeRate: 2, fundingRecommendation: { status: 'auto', recommended: null, candidates: [] }, recommendedUsable: true, resolvedFundingUtxo: null }, null, () => null, null);

    expect(row.bucket).toBe('assets');
    expect(inscriptionIds).toEqual([`${txid}i0`]);
    const inscriptionLines = card.contentLines.filter((l) => l.href?.includes(inscriptionIds[0]));
    expect(inscriptionLines).toHaveLength(1);
    expect(coinLineTestId(inscriptionLines[0])).toBe('utxo-content-line');

    const catLines = card.contentLines.filter((l) => coinLineTestId(l) === 'utxo-cat-link');
    // The SDK joins label and number with a non-breaking space.
    expect(catLines.map((l) => l.text)).toEqual(cats.map((c) => `Cat\u00a0#${c.number}`));
    expect(catLines.map((l) => l.href?.endsWith(`/cat/${cats[catLines.indexOf(l)].number}`))).toEqual([true, true]);
    // A cat has no inscription id (FAMILY_UX): no cat line carries cat21-ord's
    // `<txid>i0` key, neither as title nor in text or link.
    expect(catLines.map((l) => l.title)).toEqual([null, null]);
    for (const c of cats) { expect(JSON.stringify(catLines)).not.toContain(c.id); }
    expect(cats.map((c) => c.number)).toEqual([11, 12]);
  });
});
