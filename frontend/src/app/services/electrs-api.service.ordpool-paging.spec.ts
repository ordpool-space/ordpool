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
 * The history summary (balance chart, balance and transaction widgets) always
 * asks for 5000 rows, whatever the paging flag says: the backend reads a
 * history in parts only when it is asked for with exactly this limit
 * (address-summary-parts.ts), and electrs answers its summary length (5000)
 * and ignores `limit`, so the chart covers the same history on either upstream. 5000 is
 * the proxy's MAX_SUMMARY_LIMIT, which the proxy passes on to rbitcoin and
 * drops for electrs (electrs-proxy-middleware.ts, electrsQuery).
 */
describe('ElectrsApiService history summary', () => {
  const script = '21' + '02' + '11'.repeat(32) + 'ac';

  for (const env of [{ ORDPOOL_ADDRESS_PAGING: true }, { ORDPOOL_ADDRESS_PAGING: false }, {}]) {
    it(`limit=5000 by address and by scripthash, also after a cursor (env ${JSON.stringify(env)})`, async () => {
      const { service, seen } = setup(env);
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
  }

  it('limit=5000 on the script-hash page, which has the hash and no script', async () => {
    const { service, seen } = setup();
    const scriptHash = await calcScriptHash$(script);
    await firstValueFrom(service.getScriptHashSummaryByHash$(scriptHash));
    expect(seen).toEqual([`/api/scripthash/${scriptHash}/txs/summary?limit=5000`]);
  });
});
