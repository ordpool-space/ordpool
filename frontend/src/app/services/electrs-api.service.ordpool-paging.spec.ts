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

function setup(env: Record<string, unknown> = {}) {
  const seen: string[] = [];
  const http = {
    get: jest.fn((url: string, options?: { params?: HttpParams }) => {
      const q = options?.params?.toString();
      seen.push(q ? `${url}?${q}` : url);
      return of([]);
    }),
  };
  const state = { isBrowser: true, env, networkChanged$: new Subject<string>() };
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

/**
 * The history summary (balance chart, balance and transaction widgets):
 * rbitcoin answers 25 rows without `limit`, so with paging on (rbitcoin is
 * the upstream) the summary asks for 5000, the proxy's MAX_SUMMARY_LIMIT
 * and electrs' summary length, so the history it covers does not shrink.
 * With paging off electrs is the upstream, which answers its full summary
 * and whose proxy route refuses `limit` (501), so no `limit` is sent.
 */
describe('ElectrsApiService history summary', () => {
  const script = '21' + '02' + '11'.repeat(32) + 'ac';

  it('paging on: limit=5000, by address and by scripthash, also after a cursor', async () => {
    const { service, seen } = setup({ ORDPOOL_ADDRESS_PAGING: true });
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getAddressSummary$(ADDRESS));
    await firstValueFrom(service.getScriptHashSummary$(script));
    await firstValueFrom(service.getAddressSummary$(ADDRESS, 'ab'.repeat(32)));
    expect(seen).toEqual([
      `/api/address/${ADDRESS}/txs/summary?limit=5000`,
      `/api/scripthash/${scriptHash}/txs/summary?limit=5000`,
      `/api/address/${ADDRESS}/txs/summary?after_txid=${'ab'.repeat(32)}&limit=5000`,
    ]);
  });

  it('paging off: no limit', async () => {
    const { service, seen } = setup({ ORDPOOL_ADDRESS_PAGING: false });
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getAddressSummary$(ADDRESS));
    await firstValueFrom(service.getScriptHashSummary$(script));
    expect(seen).toEqual([
      `/api/address/${ADDRESS}/txs/summary`,
      `/api/scripthash/${scriptHash}/txs/summary`,
    ]);
  });
});
