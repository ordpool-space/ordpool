import { Injectable } from '@angular/core';
import { HttpClient, HttpContext, HttpParams, HttpResponse } from '@angular/common/http';
import { BehaviorSubject, Observable, catchError, filter, from, of, shareReplay, switchMap, take, tap } from 'rxjs';
import { Transaction, Address, Outspend, Recent, Asset, ScriptHash, AddressTxSummary, Utxo, AssetRegistryItem } from '@interfaces/electrs.interface';
import { StateService } from '@app/services/state.service';
import { BlockExtended } from '@interfaces/node-api.interface';
import { calcScriptHash$ } from '@app/bitcoin.utils';
// HACK -- Ordpool absolute URL
import { environment } from '@environments/environment';
// HACK -- Ordpool UTXO dedupe: electrs can list one outpoint twice around a confirmation
import { map } from 'rxjs';
import { dedupeUtxosByOutpoint } from 'ordpool-sdk';

// HACK -- Ordpool address paging: one page of the confirmed history.
export interface ChainPage {
  order: 'asc' | 'desc';
  limit: number;
  /** Rows to skip in `order`; 0 is not sent. */
  offset: number;
}

// HACK -- Ordpool address paging: the query of a page.
function chainPageParams(page: ChainPage): HttpParams {
  const params = new HttpParams().set('order', page.order).set('limit', String(page.limit));
  return page.offset > 0 ? params.set('offset', String(page.offset)) : params;
}

// HACK -- Ordpool: rows the history summary asks for, on either upstream
export const ORDPOOL_SUMMARY_LIMIT = 5000;

@Injectable({
  providedIn: 'root'
})
export class ElectrsApiService {
  private apiBaseUrl: string; // base URL is protocol, hostname, and port
  private apiBasePath: string; // network path is /testnet, etc. or '' for mainnet

  private requestCache = new Map<string, { subject: BehaviorSubject<any>, expiry: number }>;

  constructor(
    private httpClient: HttpClient,
    private stateService: StateService,
  ) {
    // HACK -- Ordpool absolute URL: see api.service.ts for rationale
    this.apiBaseUrl = environment.apiBaseUrl;
    if (!stateService.isBrowser) { // except when inside AU SSR process
      this.apiBaseUrl = this.stateService.env.NGINX_PROTOCOL + '://' + this.stateService.env.NGINX_HOSTNAME + ':' + this.stateService.env.NGINX_PORT;
    }
    this.apiBasePath = ''; // assume mainnet by default
    this.stateService.networkChanged$.subscribe((network) => {
      this.apiBasePath = network && network !== this.stateService.env.ROOT_NETWORK ? '/' + network : '';
    });
  }

  // HACK -- Ordpool: rows of the history summary (balance chart, balance and
  // transaction widgets), always asked for explicitly, never left to an
  // upstream's default: the backend reads a history in parts only when it is
  // asked for with exactly this limit (address-summary-parts.ts). 5000 is the
  // proxy's MAX_SUMMARY_LIMIT (backend esplora-proxy-limits.ts) and electrs'
  // summary length; the proxy passes it to rbitcoin and drops it for electrs
  // (electrsQuery), so the chart covers the same history on either upstream.
  private summaryLimit(params: HttpParams): HttpParams {
    return params.append('limit', String(ORDPOOL_SUMMARY_LIMIT));
  }

  private generateCacheKey(functionName: string, params: any[]): string {
    return functionName + JSON.stringify(params);
  }

  // delete expired cache entries
  private cleanExpiredCache(): void {
    this.requestCache.forEach((value, key) => {
      if (value.expiry < Date.now()) {
        this.requestCache.delete(key);
      }
    });
  }

  cachedRequest<T, F extends (...args: any[]) => Observable<T>>(
    apiFunction: F,
    expireAfter: number, // in ms
    ...params: Parameters<F>
  ): Observable<T> {
    this.cleanExpiredCache();

    const cacheKey = this.generateCacheKey(apiFunction.name, params);
    if (!this.requestCache.has(cacheKey)) {
      const subject = new BehaviorSubject<T | null>(null);
      this.requestCache.set(cacheKey, { subject, expiry: Date.now() + expireAfter });

      apiFunction.bind(this)(...params).pipe(
        tap(data => {
          subject.next(data as T);
        }),
        catchError((error) => {
          subject.error(error);
          return of(null);
        }),
        shareReplay(1),
      ).subscribe();
    }

    return this.requestCache.get(cacheKey).subject.asObservable().pipe(filter(val => val !== null), take(1));
  }

  getBlock$(hash: string): Observable<BlockExtended> {
    return this.httpClient.get<BlockExtended>(this.apiBaseUrl + this.apiBasePath + '/api/block/' + hash);
  }

  listBlocks$(height?: number): Observable<BlockExtended[]> {
    return this.httpClient.get<BlockExtended[]>(this.apiBaseUrl + this.apiBasePath + '/api/blocks/' + (height || ''));
  }

  // HACK -- Ordpool: context = ownRetry() for a caller that retries itself (http-retry.interceptor.ts)
  getTransaction$(txId: string, context?: HttpContext): Observable<Transaction> {
    return this.httpClient.get<Transaction>(this.apiBaseUrl + this.apiBasePath + '/api/tx/' + txId, { context });
  }

  getTransactionHex$(txId: string): Observable<string> {
    return this.httpClient.get(this.apiBaseUrl + this.apiBasePath + '/api/tx/' + txId + '/hex', { responseType: 'text' });
  }

  getRecentTransaction$(): Observable<Recent[]> {
    return this.httpClient.get<Recent[]>(this.apiBaseUrl + this.apiBasePath + '/api/mempool/recent');
  }

  getOutspend$(hash: string, vout: number): Observable<Outspend> {
    return this.httpClient.get<Outspend>(this.apiBaseUrl + this.apiBasePath + '/api/tx/' + hash + '/outspend/' + vout);
  }

  getOutspends$(hash: string): Observable<Outspend[]> {
    return this.httpClient.get<Outspend[]>(this.apiBaseUrl + this.apiBasePath + '/api/tx/' + hash + '/outspends');
  }

  getOutspendsBatched$(txids: string[]): Observable<Outspend[][]> {
    let params = new HttpParams();
    params = params.append('txids', txids.join(','));
    return this.httpClient.get<Outspend[][]>(this.apiBaseUrl + this.apiBasePath + '/api/txs/outspends', { params });
  }

  getBlockTransactions$(hash: string, index: number = 0): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/block/' + hash + '/txs/' + index);
  }

  getBlockHashFromHeight$(height: number): Observable<string> {
    return this.httpClient.get(this.apiBaseUrl + this.apiBasePath + '/api/block-height/' + height, {responseType: 'text'});
  }

  getBlockTxId$(hash: string, index: number): Observable<string> {
    return this.httpClient.get(this.apiBaseUrl + this.apiBasePath + '/api/block/' + hash + '/txid/' + index, { responseType: 'text' });
  }

  // HACK -- Ordpool: context = ownRetry() for a caller that retries itself (http-retry.interceptor.ts)
  getAddress$(address: string, context?: HttpContext): Observable<Address> {
    return this.httpClient.get<Address>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address, { context });
  }

  // HACK -- Ordpool: context = ownRetry() for a caller that retries itself (http-retry.interceptor.ts)
  getPubKeyAddress$(pubkey: string, context?: HttpContext): Observable<Address> {
    const scriptpubkey = (pubkey.length === 130 ? '41' : '21') + pubkey + 'ac';
    return this.getScriptHash$(scriptpubkey, context).pipe(
      switchMap((scripthash: ScriptHash) => {
        return of({
          ...scripthash,
          address: pubkey,
          is_pubkey: true,
        });
      })
    );
  }

  // HACK -- Ordpool: context = ownRetry() for a caller that retries itself (http-retry.interceptor.ts)
  getScriptHash$(script: string, context?: HttpContext): Observable<ScriptHash> {
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<ScriptHash>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash, { context }))
    );
  }

  // HACK -- Ordpool: context = ownRetry() for a caller that retries itself (http-retry.interceptor.ts)
  getScriptHashAddress$(scriptHash: string, context?: HttpContext): Observable<Address> {
    return this.httpClient.get<ScriptHash>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash, { context }).pipe(
      switchMap((scripthash: ScriptHash) => {
        return of({
          ...scripthash,
          address: scriptHash,
          is_scripthash: true,
        });
      })
    );
  }

  getAddressTransactions$(address: string,  txid?: string): Observable<Transaction[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/txs', { params });
  }

  getAddressTransactionsChain$(address: string, lastSeenTxid?: string): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/txs/chain' + (lastSeenTxid ? '/' + lastSeenTxid : ''));
  }

  getAddressesTransactions$(addresses: string[], txid?: string, maxTxs?: number): Observable<Transaction[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    if (maxTxs) {
      params = params.append('max_txs', maxTxs);
    }
    return this.httpClient.post<Transaction[]>(
      this.apiBaseUrl + this.apiBasePath + '/api/addresses/txs',
      addresses,
      { params }
    );
  }

  getAddressSummary$(address: string,  txid?: string): Observable<AddressTxSummary[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    params = this.summaryLimit(params); // HACK -- Ordpool
    return this.httpClient.get<AddressTxSummary[]>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/txs/summary', { params });
  }

  getAddressesSummary$(addresses: string[],  txid?: string): Observable<AddressTxSummary[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return this.httpClient.post<AddressTxSummary[]>(this.apiBaseUrl + this.apiBasePath + '/api/addresses/txs/summary', addresses, { params });
  }

  getScriptHashTransactions$(script: string,  txid?: string): Observable<Transaction[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs', { params })),
    );
  }

  // HACK -- Ordpool address paging: one numbered page of the confirmed history,
  // `/txs/chain?order=&limit=&offset=`. `order` and `limit` are always sent, so
  // an upstream that cannot page answers 501 instead of an unpaged list.
  getAddressChainTransactions$(address: string, page: ChainPage): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(
      this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/txs/chain',
      { params: chainPageParams(page) },
    );
  }

  // HACK -- Ordpool address paging: the same page for a pubkey, by scripthash.
  getScriptHashChainTransactions$(script: string, page: ChainPage): Observable<Transaction[]> {
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<Transaction[]>(
        this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/chain',
        { params: chainPageParams(page) },
      )),
    );
  }

  // HACK -- Ordpool address paging: the unconfirmed transactions of an address.
  getAddressMempoolTransactions$(address: string): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/txs/mempool');
  }

  // HACK -- Ordpool address paging: the unconfirmed transactions of a pubkey, by scripthash.
  getScriptHashMempoolTransactions$(script: string): Observable<Transaction[]> {
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/mempool')),
    );
  }

  getScriptHashTransactionsByHash$(scriptHash: string, txid?: string): Observable<Transaction[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs', { params });
  }

  getScriptHashTransactionsChain$(script: string, lastSeenTxid?: string): Observable<Transaction[]> {
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/chain' + (lastSeenTxid ? '/' + lastSeenTxid : ''))),
    );
  }

  getScriptHashTransactionsChainByHash$(scriptHash: string, lastSeenTxid?: string): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/chain' + (lastSeenTxid ? '/' + lastSeenTxid : ''));
  }

  getScriptHashesTransactions$(scripts: string[],  txid?: string): Observable<Transaction[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return from(Promise.all(scripts.map(script => calcScriptHash$(script)))).pipe(
      switchMap(scriptHashes => this.httpClient.post<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthashes/txs', scriptHashes, { params })),
    );
  }

  getScriptHashSummary$(script: string,  txid?: string): Observable<AddressTxSummary[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    params = this.summaryLimit(params); // HACK -- Ordpool
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<AddressTxSummary[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/summary', { params })),
    );
  }

  getScriptHashSummaryByHash$(scriptHash: string): Observable<AddressTxSummary[]> {
    return this.httpClient.get<AddressTxSummary[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/txs/summary', { params: this.summaryLimit(new HttpParams()) }); // HACK -- Ordpool
  }

  getAddressUtxos$(address: string): Observable<Utxo[]> {
    // HACK -- Ordpool UTXO dedupe: one row per outpoint, so the address page never double-counts a balance
    return this.httpClient.get<Utxo[]>(this.apiBaseUrl + this.apiBasePath + '/api/address/' + address + '/utxo').pipe(map((utxos) => dedupeUtxosByOutpoint(utxos)));
  }

  getScriptHashUtxos$(script: string): Observable<Utxo[]> {
    return from(calcScriptHash$(script)).pipe(
      switchMap(scriptHash => this.httpClient.get<Utxo[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/utxo')),
      // HACK -- Ordpool UTXO dedupe: same electrs endpoint shape, same duplicate-outpoint quirk
      map((utxos) => dedupeUtxosByOutpoint(utxos)),
    );
  }

  getScriptHashUtxosByHash$(scriptHash: string): Observable<Utxo[]> {
    // HACK -- Ordpool UTXO dedupe: same electrs endpoint shape, same duplicate-outpoint quirk
    return this.httpClient.get<Utxo[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthash/' + scriptHash + '/utxo').pipe(map((utxos) => dedupeUtxosByOutpoint(utxos)));
  }

  getScriptHashesSummary$(scripts: string[],  txid?: string): Observable<AddressTxSummary[]> {
    let params = new HttpParams();
    if (txid) {
      params = params.append('after_txid', txid);
    }
    return from(Promise.all(scripts.map(script => calcScriptHash$(script)))).pipe(
      switchMap(scriptHashes => this.httpClient.post<AddressTxSummary[]>(this.apiBaseUrl + this.apiBasePath + '/api/scripthashes/txs/summary', scriptHashes, { params })),
    );
  }

  getAsset$(assetId: string): Observable<Asset> {
    return this.httpClient.get<Asset>(this.apiBaseUrl + this.apiBasePath + '/api/asset/' + assetId);
  }

  getLiquidAssetsRegistry$(startIndex: number, limit: number): Observable<HttpResponse<AssetRegistryItem[]>> {
    const params = new HttpParams()
      .set('start_index', startIndex)
      .set('limit', limit)
      .set('sort_field', 'name')
      .set('sort_dir', 'asc');

    return this.httpClient.get<AssetRegistryItem[]>(this.apiBaseUrl + this.apiBasePath + '/api/assets/registry', { params, observe: 'response' });
  }

  getLiquidAssetsRegistrySearch$(query: string): Observable<AssetRegistryItem[]> {
    const params = new HttpParams().set('q', query);
    return this.httpClient.get<AssetRegistryItem[]>(this.apiBaseUrl + this.apiBasePath + '/api/assets/registry/search', { params });
  }

  getLiquidAssetRegistry$(assetId: string): Observable<AssetRegistryItem> {
    return this.httpClient.get<AssetRegistryItem>(this.apiBaseUrl + this.apiBasePath + '/api/assets/registry/' + assetId);
  }

  getAssetTransactions$(assetId: string): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/asset/' + assetId + '/txs');
  }

  getAssetTransactionsFromHash$(assetId: string, txid: string): Observable<Transaction[]> {
    return this.httpClient.get<Transaction[]>(this.apiBaseUrl + this.apiBasePath + '/api/asset/' + assetId + '/txs/chain/' + txid);
  }

  getAddressesByPrefix$(prefix: string): Observable<string[]> {
    if (prefix.toLowerCase().indexOf('bc1') === 0) {
      prefix = prefix.toLowerCase();
    }
    return this.httpClient.get<string[]>(this.apiBaseUrl + this.apiBasePath + '/api/address-prefix/' + prefix);
  }
}
