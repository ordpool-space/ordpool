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
    getTransaction$: jest.fn(),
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
  const multiScriptPubkeyTransactions$ = new Subject<any>();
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
    multiScriptPubkeyTransactions$,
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
  return { component, electrs, paramMap: route.paramMap, queryParamMap, mempoolTransactions$, mempoolRemovedTransactions$, blockTransactions$, blocks$, multiScriptPubkeyTransactions$, api };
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

      describe('rows of a block that leaves the chain', () => {
        const inBlock = (n: number, block_hash: string, height: number) => ({ ...confirmed(n, height), status: { ...confirmed(n, height).status, block_hash } });
        const history = () => of([inBlock(1, 'c', 1001), inBlock(2, 'c', 1001), inBlock(3, 'c', 1001), inBlock(4, 'a', 1000)]);
        const chainSwitch = (blocks$: Subject<any>) => {
          blocks$.next([{ height: 1001, id: 'c' }, { height: 1000, id: 'a' }]);
          blocks$.next([{ height: 1002, id: 'e' }, { height: 1001, id: 'd' }, { height: 1000, id: 'a' }]);
        };
        const shown = (c: AddressComponent) => c.transactions.map((t) => [t.txid, t.status.confirmed, t.status.block_hash]);

        it.each([['with pages', true], ['without pages', false]])('%s: each is asked for and shows where its transaction is now', (_name, paging) => {
          const { component, electrs, blocks$ } = setup({ paging, chain: history, history });
          component.ngOnInit();
          const answers: Record<string, any> = {
            [id(1)]: throwError(() => new HttpErrorResponse({ status: 404 })), // gone for good
            [id(2)]: of(inBlock(2, 'e', 1002)),
            [id(3)]: of(unconfirmed(3)),
          };
          electrs.getTransaction$.mockImplementation((txid: string) => answers[txid]);
          chainSwitch(blocks$);
          expect(electrs.getTransaction$).not.toHaveBeenCalled();
          jest.advanceTimersByTime(6000);
          expect(electrs.getTransaction$.mock.calls.map((c) => c[0])).toEqual([id(1), id(2), id(3)]);
          // A 404 counts only when it holds: the server may not have the waiting transactions back yet.
          expect(shown(component)).toEqual([[id(3), false, undefined], [id(2), true, 'e'], [id(1), true, 'c'], [id(4), true, 'a']]);
          jest.advanceTimersByTime(3_600_000);
          expect(shown(component)).toEqual([[id(3), false, undefined], [id(2), true, 'e'], [id(4), true, 'a']]);
          component.ngOnDestroy();
        });

        it('a new tip on another predecessor replaces the known block, once', () => {
          const { component, electrs, blocks$ } = setup({ paging: true, chain: () => of([inBlock(3, 'c', 1001), inBlock(4, 'a', 1000)]) });
          component.ngOnInit();
          electrs.getTransaction$.mockReturnValue(of(unconfirmed(3)));
          const known = [{ height: 1001, id: 'c', previousblockhash: 'a' }, { height: 1000, id: 'a', previousblockhash: 'z' }];
          blocks$.next(known);
          // The list still holds 'c'; the new tip says that 'd' stands there.
          const tip = { height: 1002, id: 'e', previousblockhash: 'd' };
          blocks$.next([tip, ...known]);
          jest.advanceTimersByTime(6000);
          expect(shown(component)).toEqual([[id(3), false, undefined], [id(4), true, 'a']]);
          expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
          blocks$.next([{ height: 1003, id: 'f', previousblockhash: 'e' }, tip, ...known]);
          jest.advanceTimersByTime(6000);
          expect(electrs.getTransaction$).toHaveBeenCalledTimes(1);
          expect(electrs.getAddress$).toHaveBeenCalledTimes(2);
          component.ngOnDestroy();
        });

        it('oldest first: the order of the server stays', () => {
          const asc = () => of([inBlock(4, 'a', 1000), inBlock(3, 'c', 1001), inBlock(2, 'c', 1001)]);
          const { component, electrs, blocks$ } = setup({ paging: true, query: { order: 'asc' }, chain: asc });
          component.ngOnInit();
          electrs.getTransaction$.mockImplementation((txid: string) => of(txid === id(3) ? unconfirmed(3) : inBlock(2, 'd', 1001)));
          chainSwitch(blocks$);
          jest.advanceTimersByTime(6000);
          expect(shown(component)).toEqual([[id(4), true, 'a'], [id(3), false, undefined], [id(2), true, 'd']]);
          component.ngOnDestroy();
        });

        it('the unspent coins of such a row take its new status, the others keep theirs', () => {
          const pays = (row: any) => ({ ...row, vout: [{ value: 1, scriptpubkey_address: 'other' }, { value: 5000, scriptpubkey_address: ADDRESS }] });
          const { component, electrs, blocks$ } = setup({ paging: true, chain: () => of([pays(inBlock(2, 'c', 1001)), pays(inBlock(3, 'c', 1001)), pays(inBlock(4, 'a', 1000))]) });
          component.ngOnInit();
          component.utxos = [2, 3, 4].map((n) => ({ txid: id(n), vout: 1, value: 5000, status: inBlock(n, n === 4 ? 'a' : 'c', n === 4 ? 1000 : 1001).status }));
          const before = component.utxos;
          electrs.getTransaction$.mockImplementation((txid: string) => of(txid === id(2) ? inBlock(2, 'd', 1001) : unconfirmed(3)));
          chainSwitch(blocks$);
          jest.advanceTimersByTime(6000);
          expect(component.utxos.map((u) => [u.txid, u.status.confirmed, u.status.block_hash])).toEqual([[id(2), true, 'd'], [id(3), false, undefined], [id(4), true, 'a']]);
          // The chart of the coins draws again only for a new list.
          expect(component.utxos).not.toBe(before);
          component.ngOnDestroy();
        });

        it('a late 404 does not remove the row of a page loaded meanwhile', () => {
          const { component, electrs, blocks$, queryParamMap } = setup({ paging: true, chain: () => of([inBlock(1, 'c', 1001)]) });
          component.ngOnInit();
          electrs.getTransaction$.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
          chainSwitch(blocks$);
          jest.advanceTimersByTime(6000);
          expect(electrs.getTransaction$).toHaveBeenCalledTimes(1);
          electrs.getAddressChainTransactions$.mockImplementation(() => of([inBlock(1, 'e', 1002)]));
          queryParamMap.next(convertToParamMap({}));
          jest.advanceTimersByTime(3_600_000);
          expect(electrs.getTransaction$).toHaveBeenCalledTimes(6);
          expect(shown(component)).toEqual([[id(1), true, 'e']]);
          component.ngOnDestroy();
        });

        it('a question without an answer leaves the row; a page left meanwhile takes no answer', () => {
          const log = jest.spyOn(console, 'log').mockImplementation();
          const one = () => of([inBlock(1, 'c', 1001)]);
          const { component, electrs, blocks$, queryParamMap } = setup({ paging: true, chain: one });
          component.ngOnInit();
          electrs.getTransaction$.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
          chainSwitch(blocks$);
          jest.advanceTimersByTime(3_600_000);
          expect(shown(component)).toEqual([[id(1), true, 'c']]);
          expect(log).toHaveBeenCalledTimes(1);
          log.mockRestore();

          const pending = new Subject<any>();
          electrs.getTransaction$.mockReturnValue(pending);
          blocks$.next([{ height: 1001, id: 'c' }]);
          blocks$.next([{ height: 1001, id: 'f' }]);
          jest.advanceTimersByTime(6000);
          queryParamMap.next(convertToParamMap({ page: '2' }));
          pending.next(unconfirmed(1));
          expect(shown(component)).toEqual([[id(1), true, 'c']]);
          component.ngOnDestroy();
        });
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

    describe('pages without page numbers count no transaction twice either', () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());
      const HASH = 'ab'.repeat(32);
      const SCRIPT = '0014' + '22'.repeat(20);
      const totals = (c: AddressComponent) => [c.mempoolStats.tx_count, c.chainStats.tx_count];
      const history = () => of([unconfirmed(777), confirmed(901, 1000), confirmed(900, 999)]);
      const mempool_stats = { ...EMPTY_STATS, tx_count: 1 };

      it.each([
        ['the list without pages', { paging: false }, { ...ADDRESS_ANSWER, mempool_stats }, 'getAddress$'],
        ['a script hash', { paging: true, path: 'scripthash/:id' }, { ...ADDRESS_ANSWER, mempool_stats, address: HASH, is_scripthash: true }, 'getScriptHashAddress$'],
      ] as const)('%s', (_name, options, address, question) => {
        const { component, electrs, blockTransactions$, multiScriptPubkeyTransactions$ } = setup({ ...options, address, history });
        component.ngOnInit();
        // A script hash page hears of its transactions by the script it found in its history.
        if ('is_scripthash' in address) { component.scriptOutput = { scriptpubkey: SCRIPT } as any; }
        const block = (...confirmedTxs: any[]) => 'is_scripthash' in address
          ? multiScriptPubkeyTransactions$.next({ [SCRIPT]: { confirmed: confirmedTxs } })
          : confirmedTxs.forEach((tx) => blockTransactions$.next(tx));
        const asked = electrs[question];
        expect(totals(component)).toEqual([1, 2]);

        block(confirmed(900, 999), confirmed(901, 1000)); // its own rows
        block(confirmed(5, 998)); // one below the loaded rows
        expect(totals(component)).toEqual([1, 2]);
        expect(txids(component)).toEqual([id(777), id(901), id(900)]);

        asked.mockReturnValue(of({ ...address, mempool_stats: EMPTY_STATS, chain_stats: { ...STATS, tx_count: 9 } }));
        block(confirmed(777, 1001), confirmed(902, 1001)); // the waiting row and a new one
        expect(totals(component)).toEqual([0, 3]);
        expect(txids(component).sort()).toEqual([id(777), id(902), id(901), id(900)].sort());
        jest.advanceTimersByTime(6000);
        expect(asked).toHaveBeenCalledTimes(2);
        expect(asked).toHaveBeenLastCalledWith(address.address, expect.anything());
        expect(totals(component)).toEqual([0, 9]);
        expect(component.chainStats.scriptHash).toBe('is_scripthash' in address ? HASH : undefined);
        expect(component.newTransactionsAvailable).toBe(false);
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
