import { HttpErrorResponse } from '@angular/common/http';
import { UntypedFormBuilder } from '@angular/forms';
import { convertToParamMap } from '@angular/router';
import { BehaviorSubject, NEVER, of, Subject, throwError } from 'rxjs';
import { AddressComponent } from './address.component';

/**
 * The address page when the history request fails. Our server answers 503
 * while it is busy or still indexing a long history, and 504 past its upstream
 * deadline; the page must stop loading, show the error and offer a retry.
 * The services are replaced at the component's boundary; the address and its
 * stats have the shape of an Esplora `/address/:a` answer.
 */
// A synthetic P2WPKH address: its hash is sha256('ordpool e2e paging: an address without transactions'), first 20 bytes; no key exists for it.
const ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';
const STATS = { funded_txo_count: 2, funded_txo_sum: 2000, spent_txo_count: 1, spent_txo_sum: 1000, tx_count: 2 };
const ADDRESS_ANSWER = { address: ADDRESS, chain_stats: STATS, mempool_stats: { ...STATS, funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 } };
const TX = { txid: 'ab'.repeat(32), vin: [], vout: [], status: { confirmed: true, block_height: 1, block_time: 1 } };

function setup(transactions: () => any) {
  const electrs = {
    getAddress$: jest.fn(() => of(ADDRESS_ANSWER)),
    getPubKeyAddress$: jest.fn(),
    getAddressTransactions$: jest.fn(transactions),
    getScriptHashTransactions$: jest.fn(transactions),
    getAddressUtxos$: jest.fn(() => of([])),
    getScriptHashUtxos$: jest.fn(() => of([])),
  };
  const state = {
    network: '',
    env: { OFFICIAL_MEMPOOL_SPACE: false },
    networkChanged$: new Subject<string>(),
    loadingIndicators$: of({}),
    connectionState$: NEVER,
    mempoolTransactions$: NEVER,
    mempoolRemovedTransactions$: NEVER,
    blockTransactions$: NEVER,
    blocks$: NEVER,
    accelerations$: NEVER,
    multiScriptPubkeyTransactions$: NEVER,
  };
  const ws = { want: jest.fn(), startTrackAddress: jest.fn(), stopTrackingAddress: jest.fn(), startTrackScriptPubkeys: jest.fn(), stopTrackingScriptPubkeys: jest.fn(), ensureTrackAccelerations: jest.fn(), stopTrackAccelerations: jest.fn() };
  const seo = { setTitle: jest.fn(), setDescription: jest.fn(), logSoft404: jest.fn() };
  const route = { paramMap: new BehaviorSubject(convertToParamMap({ id: ADDRESS })), fragment: of(null), snapshot: { routeConfig: { path: 'address/:id' } } };
  const component = new AddressComponent(
    route as any, electrs as any, ws as any, state as any, { playSound: jest.fn() } as any,
    { getTransactionTimes$: jest.fn(() => of([])), validateAddress$: jest.fn() } as any, seo as any, new UntypedFormBuilder(),
    { nativeElement: document.createElement('div') } as any, { runOutsideAngular: (fn: () => unknown) => fn(), run: (fn: () => unknown) => fn() } as any,
  );
  return { component, electrs };
}

describe('AddressComponent when the history request fails', () => {
  beforeAll(() => {
    (document.body as any).scrollTo = jest.fn();
  });

  it.each([503, 504])('%s stops loading and shows the error', (status) => {
    const { component } = setup(() => throwError(() => new HttpErrorResponse({ status, statusText: 'x' })));
    component.ngOnInit();
    expect(component.isLoadingTransactions).toBe(false);
    expect(component.error?.status).toBe(status);
    expect(component.address?.address).toBe(ADDRESS);
    component.ngOnDestroy();
  });

  it('"Try again" loads again and shows the history once the server answers', () => {
    let fail = true;
    const { component, electrs } = setup(() => fail ? throwError(() => new HttpErrorResponse({ status: 503 })) : of([TX]));
    component.ngOnInit();
    expect(component.error?.status).toBe(503);

    fail = false;
    component.retryAfterError();
    expect(electrs.getAddressTransactions$).toHaveBeenCalledTimes(2);
    expect(component.error).toBeUndefined();
    expect(component.isLoadingTransactions).toBe(false);
    expect(component.transactions?.map((t) => t.txid)).toEqual([TX.txid]);
    component.ngOnDestroy();
  });

  it('a failing UTXO request alone does not stop the history from showing', () => {
    const { component, electrs } = setup(() => of([TX]));
    electrs.getAddress$.mockReturnValue(of({ ...ADDRESS_ANSWER, chain_stats: { ...STATS, funded_txo_count: 5, spent_txo_count: 0 } }));
    electrs.getAddressUtxos$.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    component.ngOnInit();
    expect(component.error).toBeUndefined();
    expect(component.transactions?.map((t) => t.txid)).toEqual([TX.txid]);
    component.ngOnDestroy();
  });
});
