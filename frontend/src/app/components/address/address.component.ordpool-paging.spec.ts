import { HttpErrorResponse } from '@angular/common/http';
import { UntypedFormBuilder } from '@angular/forms';
import { convertToParamMap } from '@angular/router';
import { BehaviorSubject, NEVER, of, Subject, switchMap, throwError, timer } from 'rxjs';
import { AddressComponent } from './address.component';

/**
 * The address page with and without ORDPOOL_ADDRESS_PAGING. The services are
 * replaced at the component's boundary; the address answer has the shape of
 * Esplora `/address/:a`, the transactions the fields the page reads.
 */
// A synthetic P2WPKH address: its hash is sha256('ordpool e2e paging: an address without transactions'), first 20 bytes; no key exists for it.
const ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';
const PUBKEY = '02' + '11'.repeat(32);
const STATS = { funded_txo_count: 2, funded_txo_sum: 2000, spent_txo_count: 1, spent_txo_sum: 1000, tx_count: 2 };
const EMPTY_STATS = { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 };
const ADDRESS_ANSWER = { address: ADDRESS, chain_stats: STATS, mempool_stats: EMPTY_STATS };

const id = (n: number) => n.toString(16).padStart(64, '0');
const confirmed = (n: number, height: number) => ({ txid: id(n), vin: [], vout: [], status: { confirmed: true, block_height: height, block_time: height } });
const unconfirmed = (n: number) => ({ txid: id(n), vin: [], vout: [], status: { confirmed: false } });
/** `count` confirmed rows, newest first, heights descending from `top`. */
const descPage = (from: number, count: number, top = 1000) => Array.from({ length: count }, (_, i) => confirmed(from + i, top - i));

interface Setup {
  paging: boolean;
  query?: Record<string, string>;
  chain?: () => any;
  mempool?: () => any;
  history?: () => any;
  address?: any;
  itemsPerPage?: number;
  path?: string;
}

function setup({ paging, query = {}, chain = () => of(descPage(1, 25)), mempool = () => of([]), history = () => of([confirmed(900, 5)]), address = ADDRESS_ANSWER, itemsPerPage = 25, path = 'address/:id' }: Setup) {
  // a copy per test: the component hands these objects on, and a test can change them
  address = JSON.parse(JSON.stringify(address));
  const electrs = {
    getAddress$: jest.fn(() => of(address)),
    getPubKeyAddress$: jest.fn(() => of(address)),
    getAddressTransactions$: jest.fn(history),
    getScriptHashTransactions$: jest.fn(history),
    getAddressChainTransactions$: jest.fn(chain),
    getScriptHashChainTransactions$: jest.fn(chain),
    getAddressMempoolTransactions$: jest.fn(mempool),
    getScriptHashMempoolTransactions$: jest.fn(mempool),
    getAddressUtxos$: jest.fn(() => of([])),
    getScriptHashUtxos$: jest.fn(() => of([])),
    getScriptHashAddress$: jest.fn(() => of(address)),
    getScriptHashTransactionsByHash$: jest.fn(history),
    getScriptHashUtxosByHash$: jest.fn(() => of([])),
  };
  const mempoolTransactions$ = new Subject<any>();
  const mempoolRemovedTransactions$ = new Subject<any>();
  const blockTransactions$ = new Subject<any>();
  const blocks$ = new Subject<any>();
  const state = {
    network: '',
    env: { OFFICIAL_MEMPOOL_SPACE: false, ORDPOOL_ADDRESS_PAGING: paging, ITEMS_PER_PAGE: itemsPerPage },
    networkChanged$: new Subject<string>(),
    loadingIndicators$: of({}),
    connectionState$: NEVER,
    mempoolTransactions$,
    mempoolRemovedTransactions$,
    blockTransactions$,
    blocks$,
    accelerations$: NEVER,
    multiScriptPubkeyTransactions$: NEVER,
  };
  const ws = { want: jest.fn(), startTrackAddress: jest.fn(), stopTrackingAddress: jest.fn(), startTrackScriptPubkeys: jest.fn(), stopTrackingScriptPubkeys: jest.fn(), ensureTrackAccelerations: jest.fn(), stopTrackAccelerations: jest.fn() };
  const seo = { setTitle: jest.fn(), setDescription: jest.fn(), logSoft404: jest.fn() };
  const queryParamMap = new BehaviorSubject(convertToParamMap(query));
  const route = { paramMap: new BehaviorSubject(convertToParamMap({ id: address.address })), queryParamMap, fragment: of(null), snapshot: { routeConfig: { path } } };
  const api = { getTransactionTimes$: jest.fn((txids: string[]) => of(txids.map((_, i) => 100 + i))), validateAddress$: jest.fn() };
  const component = new AddressComponent(
    route as any, electrs as any, ws as any, state as any, { playSound: jest.fn() } as any,
    api as any, seo as any, new UntypedFormBuilder(),
    { nativeElement: document.createElement('div') } as any, { runOutsideAngular: (fn: () => unknown) => fn(), run: (fn: () => unknown) => fn() } as any,
  );
  return { component, electrs, paramMap: route.paramMap, queryParamMap, mempoolTransactions$, mempoolRemovedTransactions$, blockTransactions$, blocks$, api };
}

const txids = (c: AddressComponent) => c.transactions?.map((t) => t.txid);

describe('AddressComponent history paging', () => {
  beforeAll(() => {
    (document.body as any).scrollTo = jest.fn();
  });

  describe('flag off', () => {
    it('loads the upstream history and ignores the paging query', () => {
      const { component, electrs } = setup({ paging: false, query: { order: 'asc', page: '2' } });
      component.ngOnInit();
      expect(component.pagingActive).toBe(false);
      expect(electrs.getAddressTransactions$).toHaveBeenCalledTimes(1);
      expect(electrs.getAddressTransactions$).toHaveBeenCalledWith(ADDRESS);
      expect(electrs.getAddressChainTransactions$).not.toHaveBeenCalled();
      expect(electrs.getAddressMempoolTransactions$).not.toHaveBeenCalled();
      expect(txids(component)).toEqual([id(900)]);
      component.ngOnDestroy();
    });

    it('keeps the infinite scroll', () => {
      const { component, electrs } = setup({ paging: false, history: () => of([confirmed(900, 5)]) });
      component.ngOnInit();
      component.address.chain_stats.tx_count = 5;
      component.fullyLoaded = false;
      component.loadMore();
      expect(electrs.getAddressTransactions$).toHaveBeenLastCalledWith(ADDRESS, id(900));
      component.ngOnDestroy();
    });
  });

  describe('flag on', () => {
    it('first page newest first: the unconfirmed part above the confirmed page', () => {
      const { component, electrs } = setup({ paging: true, mempool: () => of([unconfirmed(500), unconfirmed(501)]) });
      component.ngOnInit();
      expect(electrs.getAddressTransactions$).not.toHaveBeenCalled();
      expect(electrs.getAddressChainTransactions$).toHaveBeenCalledWith(ADDRESS, { order: 'desc', limit: 25, offset: 0 });
      expect(electrs.getAddressMempoolTransactions$).toHaveBeenCalledWith(ADDRESS);
      // first-seen 100 and 101: the later one first
      expect(txids(component)).toEqual([id(501), id(500), ...descPage(1, 25).map((t) => t.txid)]);
      expect(component.pagingState).toEqual({ order: 'desc', page: 1 });
      expect(component.pageLoaded).toBe(true);
      expect(component.isLoadingTransactions).toBe(false);
      component.ngOnDestroy();
    });

    it('a page change loads only the page, at its offset, without the unconfirmed part', () => {
      const { component, electrs, queryParamMap } = setup({ paging: true });
      component.ngOnInit();
      queryParamMap.next(convertToParamMap({ page: '3' }));
      expect(electrs.getAddress$).toHaveBeenCalledTimes(1);
      expect(electrs.getAddressChainTransactions$).toHaveBeenLastCalledWith(ADDRESS, { order: 'desc', limit: 25, offset: 50 });
      expect(electrs.getAddressMempoolTransactions$).toHaveBeenCalledTimes(1);
      expect(component.pagingState).toEqual({ order: 'desc', page: 3 });
      component.ngOnDestroy();
    });

    describe('balance chart', () => {
      const answer = (tx_count: number) => ({ ...ADDRESS_ANSWER, chain_stats: { ...STATS, tx_count } });

      it('appears with the first page and stays while another loads, fails or holds a single row', () => {
        let pageAnswer: any = new Subject();
        const { component, queryParamMap } = setup({ paging: true, address: answer(26), chain: () => pageAnswer });
        component.ngOnInit();
        expect(component.showBalanceHistory).toBe(false);
        pageAnswer.next(descPage(1, 25));
        pageAnswer.complete();
        expect(component.showBalanceHistory).toBe(true);

        pageAnswer = new Subject();
        queryParamMap.next(convertToParamMap({ page: '2' }));
        expect(component.transactions).toBeNull();
        expect(component.showBalanceHistory).toBe(true);
        pageAnswer.next([confirmed(26, 975)]);
        pageAnswer.complete();
        expect(txids(component)).toEqual([id(26)]);
        expect(component.showBalanceHistory).toBe(true);

        pageAnswer = throwError(() => new HttpErrorResponse({ status: 503 }));
        queryParamMap.next(convertToParamMap({}));
        expect(component.pagingProblem).not.toBeNull();
        expect(component.showBalanceHistory).toBe(true);
        component.ngOnDestroy();
      });

      it('takes more than two transactions, confirmed and unconfirmed together', () => {
        const two = setup({ paging: true, address: answer(2), chain: () => of(descPage(1, 2)) }).component;
        two.ngOnInit();
        expect(two.showBalanceHistory).toBe(false);
        two.ngOnDestroy();
        const address = { ...answer(2), mempool_stats: { ...EMPTY_STATS, tx_count: 1 } };
        const three = setup({ paging: true, address, chain: () => of(descPage(1, 2)), mempool: () => of([unconfirmed(500)]) }).component;
        three.ngOnInit();
        expect(three.showBalanceHistory).toBe(true);
        three.ngOnDestroy();
      });

      it('another address starts without a chart and picks its own period', () => {
        let pageAnswer: any = of(descPage(1, 25));
        const { component, paramMap } = setup({ paging: true, address: answer(60), chain: () => pageAnswer, mempool: () => of([unconfirmed(500)]) });
        component.ngOnInit();
        expect([component.showBalanceHistory, component.showBalancePeriod(), component.balancePeriod]).toEqual([true, true, '1m']);
        pageAnswer = new Subject();
        paramMap.next(convertToParamMap({ id: 'another' }));
        expect([component.showBalanceHistory, !!component.showBalancePeriod()]).toEqual([false, false]);
        component.ngOnDestroy();
      });

      it('the first page picks the period, a later page keeps the choice and the toggle', () => {
        const { component, queryParamMap } = setup({ paging: true, address: answer(60), mempool: () => of([unconfirmed(500)]) });
        component.ngOnInit();
        expect(component.balancePeriod).toBe('1m');
        component.setBalancePeriod('all');
        queryParamMap.next(convertToParamMap({ page: '2' }));
        expect([component.showBalancePeriod(), component.balancePeriod]).toEqual([true, 'all']);
        queryParamMap.next(convertToParamMap({}));
        expect([component.showBalancePeriod(), component.balancePeriod]).toEqual([true, 'all']);
        component.ngOnDestroy();
      });

      it('without paging it follows the loaded rows, as upstream', () => {
        for (const [rows, shown] of [[2, false], [3, true]] as const) {
          const { component } = setup({ paging: false, history: () => of(descPage(1, rows)) });
          component.ngOnInit();
          expect(component.showBalanceHistory).toBe(shown);
          component.ngOnDestroy();
        }
      });
    });

    it('oldest first: the asked order at the offset, no unconfirmed part', () => {
      const asc = [confirmed(3, 10), confirmed(2, 11), confirmed(1, 12)];
      const { component, electrs } = setup({ paging: true, query: { order: 'asc', page: '2' }, chain: () => of(asc) });
      component.ngOnInit();
      expect(electrs.getAddressChainTransactions$).toHaveBeenCalledWith(ADDRESS, { order: 'asc', limit: 25, offset: 25 });
      expect(electrs.getAddressMempoolTransactions$).not.toHaveBeenCalled();
      expect(txids(component)).toEqual([id(3), id(2), id(1)]);
      component.ngOnDestroy();
    });

    it('the page size is ITEMS_PER_PAGE', () => {
      const { component, electrs } = setup({ paging: true, itemsPerPage: 10, query: { page: '2' }, chain: () => of(descPage(11, 10)) });
      component.ngOnInit();
      expect(component.pageSize).toBe(10);
      expect(electrs.getAddressChainTransactions$).toHaveBeenCalledWith(ADDRESS, { order: 'desc', limit: 10, offset: 10 });
      component.ngOnDestroy();
    });

    it('a pubkey pages by scripthash and takes its unconfirmed part by scripthash too', () => {
      const { component, electrs } = setup({ paging: true, mempool: () => of([unconfirmed(500)]), address: { ...ADDRESS_ANSWER, address: PUBKEY, is_pubkey: true } });
      component.ngOnInit();
      expect(electrs.getScriptHashChainTransactions$).toHaveBeenCalledWith('21' + PUBKEY + 'ac', { order: 'desc', limit: 25, offset: 0 });
      expect(electrs.getScriptHashMempoolTransactions$).toHaveBeenCalledWith('21' + PUBKEY + 'ac');
      expect(electrs.getAddressMempoolTransactions$).not.toHaveBeenCalled();
      expect(txids(component)?.[0]).toBe(id(500));
      component.ngOnDestroy();
    });

    it('501 falls back to the upstream history without an error', async () => {
      // answered after a task, as HTTP always is: the fallback reloads the
      // page view, which a synchronous answer would re-enter while the first
      // load is still being set up
      const { component, electrs } = setup({
        paging: true,
        chain: () => timer(0).pipe(switchMap(() => throwError(() => new HttpErrorResponse({ status: 501, error: 'paging needs the rbitcoin upstream' })))),
      });
      component.ngOnInit();
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(component.pagingActive).toBe(false);
      expect(electrs.getAddressTransactions$).toHaveBeenCalledWith(ADDRESS);
      expect(txids(component)).toEqual([id(900)]);
      expect(component.error).toBeUndefined();
      expect(component.pagingProblem).toBeNull();
      component.ngOnDestroy();
    });

    it('a 503 is a neutral error, and "Try again" loads the same page', () => {
      let fail = true;
      const { component, electrs } = setup({
        paging: true,
        query: { order: 'asc', page: '2' },
        chain: () => fail
          ? throwError(() => new HttpErrorResponse({ status: 503, error: 'scripthash spend index: page read budget exceeded' }))
          : of([confirmed(1, 1)]),
      });
      component.ngOnInit();
      expect(component.pagingProblem).toEqual({ kind: 'error', status: 503, detail: null });
      expect(component.error).toBeUndefined();
      expect(component.isLoadingTransactions).toBe(false);
      expect(component.pageLoaded).toBe(false);

      fail = false;
      component.retryPage();
      expect(electrs.getAddressChainTransactions$).toHaveBeenCalledTimes(2);
      expect(electrs.getAddressChainTransactions$).toHaveBeenLastCalledWith(ADDRESS, { order: 'asc', limit: 25, offset: 25 });
      expect(component.pagingProblem).toBeNull();
      expect(txids(component)).toEqual([id(1)]);
      component.ngOnDestroy();
    });

    it('an answer in the wrong order is shown as an error, not as history', () => {
      const { component } = setup({ paging: true, chain: () => of([confirmed(1, 5), confirmed(2, 6)]) });
      component.ngOnInit();
      expect(component.pagingProblem).toEqual({ kind: 'error', status: null, detail: 'the page is not in descending block order' });
      expect(component.transactions).toBeNull();
      component.ngOnDestroy();
    });

    it('a live transaction joins the newest page and is announced on any other', () => {
      const newest = setup({ paging: true });
      newest.component.ngOnInit();
      newest.mempoolTransactions$.next(unconfirmed(777));
      expect(txids(newest.component)[0]).toBe(id(777));
      expect(newest.component.newTransactionsAvailable).toBe(false);
      newest.component.ngOnDestroy();

      const older = setup({ paging: true, query: { page: '2' } });
      older.component.ngOnInit();
      const before = txids(older.component);
      expect(before).toHaveLength(25);
      older.mempoolTransactions$.next(unconfirmed(777));
      expect(txids(older.component)).toEqual(before);
      expect(older.component.newTransactionsAvailable).toBe(true);
      older.component.ngOnDestroy();
    });

    it('the unconfirmed total follows live transactions on a page that does not list them', () => {
      const { component, mempoolTransactions$, mempoolRemovedTransactions$, blockTransactions$ } = setup({ paging: true, query: { page: '2' } });
      component.ngOnInit();
      expect([component.mempoolStats.tx_count, component.chainStats.tx_count]).toEqual([0, 2]);

      mempoolTransactions$.next(unconfirmed(777));
      expect(component.mempoolStats.tx_count).toBe(1);
      mempoolTransactions$.next(unconfirmed(777));
      expect(component.mempoolStats.tx_count).toBe(1);
      mempoolRemovedTransactions$.next(unconfirmed(777));
      expect(component.mempoolStats.tx_count).toBe(0);

      mempoolTransactions$.next(unconfirmed(778));
      expect(component.mempoolStats.tx_count).toBe(1);
      blockTransactions$.next(confirmed(778, 1001));
      expect([component.mempoolStats.tx_count, component.chainStats.tx_count]).toEqual([0, 3]);
      component.ngOnDestroy();
    });

    it('an unconfirmed row the page loaded with is not counted again', () => {
      const { component, mempoolTransactions$ } = setup({
        paging: true, mempool: () => of([unconfirmed(777)]),
        address: { ...ADDRESS_ANSWER, mempool_stats: { ...EMPTY_STATS, tx_count: 1 } },
      });
      component.ngOnInit();
      expect(txids(component)[0]).toBe(id(777));
      mempoolTransactions$.next(unconfirmed(777));
      expect(component.mempoolStats.tx_count).toBe(1);
      component.ngOnDestroy();
    });

    it('the totals follow live transactions while a page loads', () => {
      const answer = new Subject<any>();
      const { component, mempoolTransactions$, blockTransactions$ } = setup({ paging: true, chain: () => answer });
      component.ngOnInit();
      expect(component.transactions).toBeNull();
      mempoolTransactions$.next(unconfirmed(777));
      mempoolTransactions$.next(unconfirmed(778));
      expect(component.mempoolStats.tx_count).toBe(2);
      blockTransactions$.next(confirmed(777, 1001));
      expect([component.mempoolStats.tx_count, component.chainStats.tx_count]).toEqual([1, 3]);
      component.ngOnDestroy();
    });

    describe('a block names a transaction the page does not have as waiting', () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());
      const totals = (c: AddressComponent) => [c.mempoolStats.tx_count, c.chainStats.tx_count];
      const counting = (tx_count: number) => ({ ...ADDRESS_ANSWER, chain_stats: { ...STATS, tx_count } });
      // The address of the history in e2e/paging/paging-harness.ts.
      const OTHER = 'bc1qj2uv8ft04sfpmhxll0y9kqhmnmmgzqu2zplyzu';

      it('one of its own confirmed rows: no second count, the order stays, the server is asked once', () => {
        const asc = [confirmed(3, 10), confirmed(2, 11), confirmed(1, 12)];
        const { component, electrs, blockTransactions$ } = setup({ paging: true, query: { order: 'asc' }, chain: () => of(asc) });
        component.ngOnInit();
        const rows = txids(component);
        blockTransactions$.next(confirmed(2, 11));
        blockTransactions$.next(confirmed(1, 12));
        expect(totals(component)).toEqual([0, 2]);
        expect(txids(component)).toEqual(rows);
        jest.advanceTimersByTime(6000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
        expect(totals(component)).toEqual([0, 2]);
        expect(component.newTransactionsAvailable).toBe(false);
        component.ngOnDestroy();
      });

      it('an older one of another page: no row, no second count', () => {
        const { component, blockTransactions$ } = setup({ paging: true });
        component.ngOnInit();
        const rows = txids(component);
        blockTransactions$.next(confirmed(999, 1000)); // the height of the page's newest row
        jest.advanceTimersByTime(6000);
        expect(txids(component)).toEqual(rows);
        expect(totals(component)).toEqual([0, 2]);
        component.ngOnDestroy();
      });

      it('a new one: its row on the newest page, the totals of the server, the chart untouched', () => {
        const { component, electrs, blockTransactions$ } = setup({ paging: true });
        component.ngOnInit();
        const chartInput = component.address.chain_stats;
        electrs.getAddress$.mockReturnValue(of({ ...ADDRESS_ANSWER, chain_stats: { ...STATS, tx_count: 4, funded_txo_sum: 9000 } }));
        blockTransactions$.next(confirmed(998, 1001));
        blockTransactions$.next(confirmed(999, 1001));
        expect(txids(component).slice(0, 3).sort()).toEqual([id(1), id(998), id(999)].sort());
        jest.advanceTimersByTime(6000);
        expect(totals(component)).toEqual([0, 4]);
        expect(component.chainStats.funded_txo_sum).toBe(9000);
        expect(component.address.chain_stats).toBe(chartInput);
        component.ngOnDestroy();
      });

      it('a new one on any other page is announced once the server counts it', () => {
        const { component, electrs, blockTransactions$ } = setup({ paging: true, query: { page: '2' } });
        component.ngOnInit();
        electrs.getAddress$.mockReturnValue(of({ ...ADDRESS_ANSWER, chain_stats: { ...STATS, tx_count: 3 } }));
        blockTransactions$.next(confirmed(999, 1001));
        expect(component.newTransactionsAvailable).toBe(false);
        jest.advanceTimersByTime(6000);
        expect(component.newTransactionsAvailable).toBe(true);
        expect(totals(component)).toEqual([0, 3]);
        component.ngOnDestroy();
      });

      it('a refused question keeps the totals and is asked again by itself', () => {
        const { component, electrs, blockTransactions$ } = setup({ paging: true });
        component.ngOnInit();
        electrs.getAddress$
          .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 429 })))
          .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 0 })))
          .mockReturnValue(of(counting(3)));
        blockTransactions$.next(confirmed(999, 1001));
        jest.advanceTimersByTime(6000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
        expect(totals(component)).toEqual([0, 2]);
        jest.advanceTimersByTime(30_000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(3);
        expect(totals(component)).toEqual([0, 2]);
        jest.advanceTimersByTime(60_000);
        expect(totals(component)).toEqual([0, 3]);
        component.ngOnDestroy();
      });

      it('gives up after five repeats, with the totals as shown; the next block asks again', () => {
        const log = jest.spyOn(console, 'log').mockImplementation();
        const { component, electrs, blockTransactions$ } = setup({ paging: true });
        component.ngOnInit();
        electrs.getAddress$.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
        blockTransactions$.next(confirmed(999, 1001));
        jest.advanceTimersByTime(3_600_000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(1 + 1 + 5);
        expect(log).toHaveBeenCalledTimes(1);
        expect(totals(component)).toEqual([0, 2]);
        electrs.getAddress$.mockReturnValue(of(counting(4)));
        blockTransactions$.next(confirmed(998, 1002));
        jest.advanceTimersByTime(6000);
        expect(totals(component)).toEqual([0, 4]);
        log.mockRestore();
        component.ngOnDestroy();
      });

      it('another address: a late answer counts for nothing, and a refused question is not repeated', () => {
        const other = { ...counting(7), address: OTHER };
        for (const late of ['answer', 'refusal']) {
          const pending = new Subject<any>();
          const { component, electrs, paramMap, blockTransactions$ } = setup({ paging: true });
          component.ngOnInit();
          electrs.getAddress$.mockReturnValueOnce(pending);
          blockTransactions$.next(confirmed(999, 1001));
          jest.advanceTimersByTime(6000);
          expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
          electrs.getAddress$.mockReturnValue(of(other));
          paramMap.next(convertToParamMap({ id: OTHER }));
          expect(totals(component)).toEqual([0, 7]);
          if (late === 'answer') { pending.next(counting(3)); } else { pending.error(new HttpErrorResponse({ status: 429 })); }
          jest.advanceTimersByTime(3_600_000);
          expect(totals(component)).toEqual([0, 7]);
          expect(electrs.getAddress$).toHaveBeenCalledTimes(3);
          component.ngOnDestroy();
        }
      });

      it('open pages do not all ask at the same moment', () => {
        const askedAfter = (random: number) => {
          const spy = jest.spyOn(Math, 'random').mockReturnValue(random);
          const { component, electrs, blockTransactions$ } = setup({ paging: true });
          component.ngOnInit();
          blockTransactions$.next(confirmed(999, 1001));
          let ms = 0;
          while (electrs.getAddress$.mock.calls.length < 2 && ms < 10_000) { jest.advanceTimersByTime(100); ms += 100; }
          component.ngOnDestroy();
          spy.mockRestore();
          return ms;
        };
        expect([0, 0.5, 1].map(askedAfter)).toEqual([3000, 4500, 6000]);
      });

      it('a waiting row that a block takes moves at once, and the server has the last word', () => {
        const { component, electrs, blockTransactions$ } = setup({
          paging: true, mempool: () => of([unconfirmed(777)]),
          address: { ...ADDRESS_ANSWER, mempool_stats: { ...EMPTY_STATS, tx_count: 1 } },
        });
        component.ngOnInit();
        electrs.getAddress$.mockReturnValue(of(counting(5)));
        blockTransactions$.next(confirmed(777, 1001));
        expect(totals(component)).toEqual([0, 3]);
        jest.advanceTimersByTime(6000);
        expect(totals(component)).toEqual([0, 5]);
        component.ngOnDestroy();
      });

      it('a block that leaves the chain: the totals are asked for again; known and new blocks ask nothing', () => {
        const { component, electrs, blocks$ } = setup({ paging: true });
        component.ngOnInit();
        electrs.getAddress$.mockReturnValue(of(counting(1)));
        blocks$.next([{ height: 1000, id: 'a' }, { height: 999, id: 'b' }]);
        blocks$.next([{ height: 1001, id: 'c' }, { height: 1000, id: 'a' }, { height: 999, id: 'b' }]);
        jest.advanceTimersByTime(6000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(1);
        blocks$.next([{ height: 1001, id: 'd' }, { height: 1000, id: 'a' }]);
        jest.advanceTimersByTime(6000);
        expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
        expect(totals(component)).toEqual([0, 1]);
        component.ngOnDestroy();
      });

      it('a row whose transaction sits in another block after a chain switch takes that block', () => {
        const inBlock = (block_hash: string, height: number) => ({ ...confirmed(1, height), status: { ...confirmed(1, height).status, block_hash } });
        const { component, blockTransactions$ } = setup({ paging: true, chain: () => of([inBlock('a', 1000)]) });
        component.ngOnInit();
        blockTransactions$.next(inBlock('b', 1001));
        expect(component.transactions).toHaveLength(1);
        expect(component.transactions[0].status).toEqual(inBlock('b', 1001).status);
        component.ngOnDestroy();
      });
    });

    it('a script hash page loads the history by its hash, without pages', () => {
      const hash = 'ab'.repeat(32);
      const { component, electrs } = setup({ paging: true, path: 'scripthash/:id', address: { ...ADDRESS_ANSWER, address: hash, is_scripthash: true } });
      component.ngOnInit();
      expect(component.pagingActive).toBe(false);
      expect(electrs.getScriptHashTransactionsByHash$).toHaveBeenCalledWith(hash);
      expect(electrs.getAddressChainTransactions$).not.toHaveBeenCalled();
      expect(txids(component)).toEqual([id(900)]);
      component.ngOnDestroy();
    });

    it('has no infinite scroll', () => {
      const { component, electrs } = setup({ paging: true });
      component.ngOnInit();
      component.loadMore();
      expect(electrs.getAddressTransactions$).not.toHaveBeenCalled();
      expect(electrs.getAddressChainTransactions$).toHaveBeenCalledTimes(1);
      component.ngOnDestroy();
    });
  });
});
