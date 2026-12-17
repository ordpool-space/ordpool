import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService } from './ord-api.service';

// ord's `/inscription/<id>` JSON carries `number` (captured from
// https://ord.ordpool.space, 2026-12-17: 6fb976ab…2799i0 answers
// {"id":"6fb976ab…i0","number":…,"height":767430,…}).
const ID = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';

describe('OrdApiService.getInscriptionNumber', () => {
  function serviceAnswering(answer: (url: string) => unknown) {
    const requested: string[] = [];
    const http = {
      get: (url: string) => {
        requested.push(url);
        const a = answer(url);
        return typeof a === 'number' && a >= 400 || a === 0
          ? throwError(() => new HttpErrorResponse({ status: a as number, url }))
          : of(a);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: http },
        { provide: WalletService, useValue: { isMainnet: true } },
      ],
    });
    return { service: TestBed.inject(OrdApiService), requested };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('answers the number ord lists, cursed (negative) ones included', async () => {
    const { service, requested } = serviceAnswering(() => ({ id: ID, number: -12 }));
    await expect(firstValueFrom(service.getInscriptionNumber(ID))).resolves.toBe(-12);
    expect(requested).toEqual([`https://ord.ordpool.space/inscription/${ID}`]);
  });

  it('answers null when our ord says 404, without asking the fallback the browser blocks', async () => {
    const { service, requested } = serviceAnswering((url) => (url.includes('ord.ordpool.space') ? 404 : 0));
    await expect(firstValueFrom(service.getInscriptionNumber(ID))).resolves.toBeNull();
    expect(requested).toEqual([`https://ord.ordpool.space/inscription/${ID}`]);
  });

  it('errors when no ord answers', async () => {
    const { service } = serviceAnswering(() => 503);
    await expect(firstValueFrom(service.getInscriptionNumber(ID))).rejects.toBeInstanceOf(HttpErrorResponse);
  });

  it('answers null for a record about another inscription', async () => {
    const { service } = serviceAnswering(() => ({ id: 'ff'.repeat(32) + 'i0', number: 5 }));
    await expect(firstValueFrom(service.getInscriptionNumber(ID))).resolves.toBeNull();
  });
});
