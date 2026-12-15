import { HttpParams } from '@angular/common/http';
import { firstValueFrom, of, Subject } from 'rxjs';
import { ElectrsApiService } from './electrs-api.service';
import { calcScriptHash$ } from '@app/bitcoin.utils';

/**
 * The request shapes of the paging calls: `order` and `limit` are always query
 * params, `offset` only past the first page. HttpClient is replaced at the
 * service's boundary and records each URL with its params.
 */
// A synthetic P2WPKH address: its hash is sha256('ordpool e2e paging: an address without transactions'), first 20 bytes; no key exists for it.
const ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';

function setup() {
  const seen: string[] = [];
  const http = {
    get: jest.fn((url: string, options?: { params?: HttpParams }) => {
      const q = options?.params?.toString();
      seen.push(q ? `${url}?${q}` : url);
      return of([]);
    }),
  };
  const state = { isBrowser: true, env: {}, networkChanged$: new Subject<string>() };
  return { service: new ElectrsApiService(http as any, state as any), seen };
}

describe('ElectrsApiService paging calls', () => {
  it('first page and a page at an offset, by address', async () => {
    const { service, seen } = setup();
    await firstValueFrom(service.getAddressChainTransactions$(ADDRESS, { order: 'desc', limit: 25, offset: 0 }));
    await firstValueFrom(service.getAddressChainTransactions$(ADDRESS, { order: 'asc', limit: 25, offset: 50 }));
    expect(seen).toEqual([
      `/api/address/${ADDRESS}/txs/chain?order=desc&limit=25`,
      `/api/address/${ADDRESS}/txs/chain?order=asc&limit=25&offset=50`,
    ]);
  });

  it('a pubkey by its scripthash', async () => {
    const { service, seen } = setup();
    const script = '21' + '02' + '11'.repeat(32) + 'ac';
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getScriptHashChainTransactions$(script, { order: 'desc', limit: 25, offset: 25 }));
    expect(seen).toEqual([`/api/scripthash/${scriptHash}/txs/chain?order=desc&limit=25&offset=25`]);
  });

  it('the unconfirmed part', async () => {
    const { service, seen } = setup();
    await firstValueFrom(service.getAddressMempoolTransactions$(ADDRESS));
    expect(seen).toEqual([`/api/address/${ADDRESS}/txs/mempool`]);
  });

  it('the unconfirmed part of a pubkey, by its scripthash', async () => {
    const { service, seen } = setup();
    const script = '21' + '02' + '11'.repeat(32) + 'ac';
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getScriptHashMempoolTransactions$(script));
    expect(seen).toEqual([`/api/scripthash/${scriptHash}/txs/mempool`]);
  });
});
