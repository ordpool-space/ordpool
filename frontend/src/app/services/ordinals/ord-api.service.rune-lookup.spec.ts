import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService } from './ord-api.service';

// Block 840000, tx 0f37c664…d196 mints `8400000:1`, a rune id that was never
// etched. Every ord answers 404 for it; that must render as "no such rune",
// not as a skeleton that never resolves plus an unhandled error.
describe('OrdApiService.getRuneLookup', () => {
  function serviceAnswering(status: number, body: unknown = null) {
    const requested: string[] = [];
    const http = {
      // `/rune` is read as text (responseType 'text') and parsed losslessly,
      // so a 200 hands over the JSON text, as HttpClient does
      get: (url: string, opts?: { responseType?: string }) => {
        requested.push(url);
        const payload = opts?.responseType === 'text' ? JSON.stringify(body) : body;
        return status === 200 ? of(payload) : throwError(() => new HttpErrorResponse({ status, url }));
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

  it('answers rune: null when every ord says 404', async () => {
    const { service, requested } = serviceAnswering(404);
    await expect(firstValueFrom(service.getRuneLookup(8400000, 1))).resolves.toEqual({ rune: null });
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((u) => u.endsWith('/rune/8400000:1'))).toBe(true);
  });

  // Our ord's 404 is the answer, asked once: with a display fallback that the
  // browser blocks (status 0), "no such rune" once read "could not be looked
  // up" (mapping FE-03 lists only our ord instance).
  it('takes our ord\'s 404 as the answer, with one request', async () => {
    const requested: string[] = [];
    const http = {
      get: (url: string) => {
        requested.push(url);
        return throwError(() => new HttpErrorResponse({ status: url.includes('ord.ordpool.space') ? 404 : 0, url }));
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: http },
        { provide: WalletService, useValue: { isMainnet: true } },
      ],
    });
    const service = TestBed.inject(OrdApiService);
    await expect(firstValueFrom(service.getRuneLookup(8400000, 1))).resolves.toEqual({ rune: null });
    expect(requested).toEqual(['https://ord.ordpool.space/rune/8400000:1']);
  });

  it('passes the rune through when ord knows it', async () => {
    const rune = { entry: { spaced_rune: 'Z•Z•Z•Z•Z•FEHU•Z•Z•Z•Z•Z', symbol: 'ᚠ', etching: '2bb85f4b004be6da54f766c17c1e855187327112c231ef2ff35ebad0ea67c69e' } };
    const { service } = serviceAnswering(200, rune);
    await expect(firstValueFrom(service.getRuneLookup(840000, 1))).resolves.toEqual({ rune });
  });

  it('still errors on anything other than 404', async () => {
    const { service } = serviceAnswering(503);
    await expect(firstValueFrom(service.getRuneLookup(840000, 1))).rejects.toBeInstanceOf(HttpErrorResponse);
  });

  it('fresh: reads the mint count again, where the plain lookup keeps the first answer', async () => {
    const body = { entry: { spaced_rune: 'FULL', mints: 4 } };
    const { service } = serviceAnswering(200, body);
    const mints = async (options?: { fresh?: boolean }) => (await firstValueFrom(service.getRuneLookup(900000, 7, options))).rune?.entry.mints;
    expect(await mints()).toBe(4);
    body.entry.mints = 5;
    expect(await mints()).toBe(4);
    expect(await mints({ fresh: true })).toBe(5);
  });

  it('getTxEtching asks again after "none", which ord also says before it has the block, and keeps a name', async () => {
    const body = { etching: null as string | null };
    const { service, requested } = serviceAnswering(200, body);
    const etching = () => firstValueFrom(service.getTxEtching('ab'.repeat(32)));
    expect(await etching()).toBe(null);
    body.etching = 'FRESH•RUNE';
    expect(await etching()).toBe('FRESH•RUNE');
    expect(await etching()).toBe('FRESH•RUNE');
    expect(requested).toHaveLength(2);
  });
});
