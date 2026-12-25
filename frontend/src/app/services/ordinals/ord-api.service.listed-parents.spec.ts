import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService } from './ord-api.service';

// ord's `/r/parents/<id>` answers `{ ids, more, page_index }`, 100 ids a page
// (ord.ordpool.space for f988fe4b…5746i0, 2026-12-25: 11 ids, more false, page_index 0).
const ID = 'f988fe4b414a3f3d4a815dd1b1675dea0ba6140b1d698d8970273c781fb95746i0';
const URL = `https://ord.ordpool.space/r/parents/${ID}`;
const parent = (n: number): string => n.toString(16).padStart(64, '0') + 'i0';

describe('OrdApiService.getListedParents', () => {
  afterEach(() => TestBed.resetTestingModule());

  /** ord holding `listed` as the parents of ID, or answering `status`. */
  function ordWith(listed: string[], status?: number) {
    const requested: string[] = [];
    const http = { get: (url: string) => {
      requested.push(url);
      if (status) { return throwError(() => new HttpErrorResponse({ status, url })); }
      const page = Number(url.slice(URL.length + 1) || 0);
      return of({ ids: listed.slice(page * 100, (page + 1) * 100), more: listed.length > (page + 1) * 100, page_index: page });
    } };
    TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }, { provide: WalletService, useValue: { isMainnet: true } }] });
    const ask = (claimed: string[]) => firstValueFrom(TestBed.inject(OrdApiService).getListedParents(ID, claimed));
    return { ask, requested };
  }

  it('answers the claimed parents ord lists, and only those', async () => {
    const { ask, requested } = ordWith([parent(1), parent(2)]);
    await expect(ask([parent(2), parent(3)])).resolves.toEqual([parent(2)]);
    expect(requested).toEqual([URL]);
  });

  it('reads further pages while a claim is missing, and stops once every claim is found', async () => {
    const { ask, requested } = ordWith(Array.from({ length: 350 }, (_, i) => parent(i)));
    await expect(ask([parent(5), parent(150)])).resolves.toEqual([parent(5), parent(150)]);
    expect(requested).toEqual([URL, `${URL}/1`]);
  });

  it('reads ten pages at most; what is not among them is not listed', async () => {
    const { ask, requested } = ordWith(Array.from({ length: 5_000 }, (_, i) => parent(i)));
    await expect(ask([parent(999), parent(1_000)])).resolves.toEqual([parent(999)]);
    expect(requested).toHaveLength(10);
  });

  it('answers none for an inscription ord does not know', async () => {
    await expect(ordWith([], 404).ask([parent(1)])).resolves.toEqual([]);
  });

  it('errors when ord does not answer', async () => {
    await expect(ordWith([], 503).ask([parent(1)])).rejects.toBeInstanceOf(HttpErrorResponse);
  });
});
