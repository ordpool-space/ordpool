import { HttpParams } from '@angular/common/http';
import { firstValueFrom, of, Subject } from 'rxjs';
import { ElectrsApiService } from './electrs-api.service';
import { calcScriptHash$ } from '@app/bitcoin.utils';

/**
 * The request shapes of the paging calls: the cursor is a path segment of
 * `/txs/chain/<txid>`, `order` and `limit` are always query params. HttpClient
 * is replaced at the service's boundary and records each URL with its params.
 */
const ADDRESS = 'bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h';
const TXID = 'ab'.repeat(32);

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
  it('first page and a page after a txid, by address', async () => {
    const { service, seen } = setup();
    await firstValueFrom(service.getAddressChainTransactions$(ADDRESS, { order: 'desc', limit: 25 }));
    await firstValueFrom(service.getAddressChainTransactions$(ADDRESS, { order: 'asc', limit: 100, afterTxid: TXID }));
    expect(seen).toEqual([
      `/api/address/${ADDRESS}/txs/chain?order=desc&limit=25`,
      `/api/address/${ADDRESS}/txs/chain/${TXID}?order=asc&limit=100`,
    ]);
  });

  it('a pubkey by its scripthash', async () => {
    const { service, seen } = setup();
    const script = '21' + '02' + '11'.repeat(32) + 'ac';
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getScriptHashChainTransactions$(script, { order: 'desc', limit: 50, afterTxid: TXID }));
    expect(seen).toEqual([`/api/scripthash/${scriptHash}/txs/chain/${TXID}?order=desc&limit=50`]);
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
