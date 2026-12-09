// The runestone viewer module imports formatRunePile/formatRuneAmount from the
// SDK barrel; `/rune` is its dependency-free subpath (see rune-label.helper.spec.ts).
jest.mock('ordpool-sdk', () => ({
  formatRunePile: jest.requireActual('ordpool-sdk/rune').formatRunePile,
  parseOrdJson: jest.requireActual('ordpool-sdk/rune').parseOrdJson,
  formatRuneAmount: jest.requireActual('ordpool-sdk/rune').formatRuneAmount,
  WalletService: class {},
}));

import { HttpClient, HttpHeaders } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService, RuneEntry } from './ord-api.service';
import { toRuneEntryFacts } from '../../components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component';
import { mintEffect, runeAmountText } from '../../components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects';

/**
 * Contract rows of docs/ord-json-api-mapping.md that run through ordpool's
 * own ord client. Shapes from https://ord.ordpool.space, 2026-12-09:
 * `/rune/840000:28` has `"terms": null`; `/rune/1:0` has
 * `"cap": 340282366920938463463374607431768211455` as a bare number.
 */
describe('ord JSON API, as ordpool reads it', () => {

  afterEach(() => TestBed.resetTestingModule());

  it('GEN-01: every ord read asks for exactly application/json', async () => {
    const accepts: (string | null)[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: { get: (_url: string, opts: { headers: HttpHeaders }) => { accepts.push(opts.headers.get('Accept')); return of({ etching: null }); } } },
        { provide: WalletService, useValue: { isMainnet: true } },
      ],
    });
    await firstValueFrom(TestBed.inject(OrdApiService).getTxEtching('ab'.repeat(32)));
    expect(accepts).toEqual(['application/json']);
  });

  it('RUN-01: a rune entry with terms null and symbol null keeps both null', () => {
    const entry = { block: 840000, mints: 0, divisibility: 0, symbol: null, terms: null } as unknown as RuneEntry;
    expect(toRuneEntryFacts(entry)).toEqual({ block: 840000, mints: 0, divisibility: 0, symbol: null, terms: null });
  });

  it('a u128 that JSON.parse already rounded is never shown as a figure', () => {
    // what HttpClient makes of 340282366920938463463374607431768211455
    const rounded = JSON.parse('340282366920938463463374607431768211455') as number;
    const entry = {
      block: 1, mints: 0, divisibility: 0, symbol: '⧉',
      terms: { amount: rounded, cap: rounded, height: [840000, 1050000], offset: [null, null] },
    } as unknown as RuneEntry;
    expect(mintEffect(toRuneEntryFacts(entry), { height: 900000, ordHeight: 979000 })).toEqual({ kind: 'credited', amountText: null });
  });

  // D-15, deliberate: ord-proxy's /block lists 8 featured inscriptions where
  // ord lists all; nothing in the frontend calls getBlockData.
  it('BLK-03: getBlockData reads /block/<height> and has no caller', async () => {
    const requested: string[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: { get: (url: string) => { requested.push(url); return of({ inscriptions: [] }); } } },
        { provide: WalletService, useValue: { isMainnet: true } },
      ],
    });
    await firstValueFrom(TestBed.inject(OrdApiService).getBlockData(840000));
    expect(requested).toEqual(['https://ord.ordpool.space/block/840000']);
  });

  // live https://ord.ordpool.space/rune/1:0, 2026-12-09: the cap is u128::MAX as a bare number
  const RUNE_1_0 = '{"entry":{"block":1,"burned":0,"divisibility":0,"etching":"0000000000000000000000000000000000000000000000000000000000000000",'
    + '"mints":0,"number":0,"premine":0,"spaced_rune":"UNCOMMON•GOODS","symbol":"⧉","terms":{"amount":1,'
    + '"cap":340282366920938463463374607431768211455,"height":[840000,1050000],"offset":[null,null]},"timestamp":0,"turbo":true},'
    + '"id":"1:0","mintable":true,"parent":null}';

  function ordAnswering(text: string) {
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: { get: (_url: string, opts: { responseType?: string }) => of(opts.responseType === 'text' ? text : JSON.parse(text)) } },
        { provide: WalletService, useValue: { isMainnet: true } },
      ],
    });
    return TestBed.inject(OrdApiService);
  }

  it('GEN-03: a u128 from /rune arrives exact, through the SDK\'s parseOrdJson', async () => {
    const { rune } = await firstValueFrom(ordAnswering(RUNE_1_0).getRuneLookup(1, 0));
    expect(rune?.entry.terms?.cap).toBe(340282366920938463463374607431768211455n);
  });

  it('PIL-05: the u128 cap of /rune/1:0 renders with every digit', async () => {
    const { rune } = await firstValueFrom(ordAnswering(RUNE_1_0).getRuneLookup(1, 0));
    const cap = rune?.entry.terms?.cap ?? 0;
    expect(runeAmountText(cap, 0, rune?.entry.symbol)).toBe('340282366920938463463374607431768211455\u00A0⧉');
  });
});
