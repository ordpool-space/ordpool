import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { WalletService } from 'ordpool-sdk';

import { OrdApiService } from './ord-api.service';
import { environment as prod } from '../../../environments/environment.prod';

/**
 * Mapping X-01 (runes NET-03, NET-04), a deliberate deviation pinned as it
 * is: OrdApiService picks its upstreams by `WalletService.isMainnet`, which is
 * the constructor network, and app.module.ts provides `bitcoinNetwork` as
 * Network.Mainnet. ordpool v2 ships mainnet only, so the testnet arm never
 * runs and its list is empty. If test networks come back, this branch has to
 * follow the page's network instead (DISPUTED-verdicts-misc X-01).
 */
describe('OrdApiService upstreams by network (mapping X-01)', () => {
  function service(isMainnet: boolean) {
    const requested: string[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: { get: (url: string) => { requested.push(url); return of({ etching: null }); } } },
        { provide: WalletService, useValue: { isMainnet } },
      ],
    });
    return { ord: TestBed.inject(OrdApiService), requested };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('mainnet reads our ord instance first', async () => {
    const { ord, requested } = service(true);
    await firstValueFrom(ord.getTxEtching('ab'.repeat(32)));
    expect(requested[0]).toBe(`https://ord.ordpool.space/tx/${'ab'.repeat(32)}`);
  });

  // D-06, deliberate: a display read walks to UniSat's stock ord when ours fails
  it('FE-03: display reads fall back to ordinals.unisat.io after our ord instance', () => {
    expect(prod.ordBaseUrls).toEqual(['https://ord.ordpool.space', 'https://ordinals.unisat.io']);
  });

  it('NET-03: the production build has no testnet ord upstream', () => {
    expect(prod.ordBaseUrlsTestnet).toEqual([]);
  });

  it('NET-04: the testnet arm fails fast with no upstream, which no shipped build reaches', async () => {
    const { ord } = service(false);
    await expect(firstValueFrom(ord.getTxEtching('ab'.repeat(32)))).rejects.toThrow('No ord upstreams configured');
  });
});
