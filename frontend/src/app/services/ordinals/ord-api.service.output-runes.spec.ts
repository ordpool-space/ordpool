import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService } from './ord-api.service';

// ord's `/output/<outpoint>` JSON, captured from https://ord.ordpool.space on
// 2026-12-17 (c843c658…deca:0, trimmed to two runes): `runes` maps the spaced
// name to { amount, divisibility, symbol }, amounts as bare JSON numbers that
// can exceed 2^53.
const OUTPOINT = 'c843c658b3b3c4435b90d7ea12422dd0c8f34858617498fd29323e6380ebdeca:0';
const CAPTURED = '{"indexed":true,"outpoint":"' + OUTPOINT + '","runes":{"RUNEKINGDOM•IO":{"amount":797841000000000000000000,"divisibility":18,"symbol":"🐉"},'
  + '"RSIC•GENESIS•RUNE":{"amount":888,"divisibility":0,"symbol":"⧈"}},"spent":false}';

describe('OrdApiService.getOutputRunes', () => {
  function serviceAnswering(answer: (url: string) => string | number) {
    const requested: string[] = [];
    const http = {
      get: (url: string) => {
        requested.push(url);
        const a = answer(url);
        return typeof a === 'number' ? throwError(() => new HttpErrorResponse({ status: a, url })) : of(a);
      },
    };
    TestBed.configureTestingModule({
      providers: [{ provide: HttpClient, useValue: http }, { provide: WalletService, useValue: { isMainnet: true } }],
    });
    return { service: TestBed.inject(OrdApiService), requested };
  }
  afterEach(() => TestBed.resetTestingModule());

  // The SDK's RuneBalance keeps the amount as its exact decimal digits.
  it('reads every balance exactly, an amount above 2^53 included', async () => {
    const { service, requested } = serviceAnswering(() => CAPTURED);
    await expect(firstValueFrom(service.getOutputRunes(OUTPOINT))).resolves.toEqual({
      indexed: true, spent: false,
      runes: {
        'RUNEKINGDOM•IO': { amount: '797841000000000000000000', divisibility: 18, symbol: '🐉' },
        'RSIC•GENESIS•RUNE': { amount: '888', divisibility: 0, symbol: '⧈' },
      },
    });
    expect(requested).toEqual([`https://ord.ordpool.space/output/${OUTPOINT}`]);
  });

  it('a spent output: ord no longer lists what it held', async () => {
    const { service } = serviceAnswering(() => '{"indexed":true,"runes":{},"spent":true}');
    await expect(firstValueFrom(service.getOutputRunes(OUTPOINT))).resolves.toEqual({ indexed: true, spent: true, runes: {} });
  });

  it('404 from our ord is null, without the fallback the browser blocks', async () => {
    const { service, requested } = serviceAnswering((url) => (url.includes('ord.ordpool.space') ? 404 : 0));
    await expect(firstValueFrom(service.getOutputRunes(OUTPOINT))).resolves.toBeNull();
    expect(requested).toEqual([`https://ord.ordpool.space/output/${OUTPOINT}`]);
  });
});
