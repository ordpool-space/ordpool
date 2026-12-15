import {
  parsePagingQuery, pagingQueryParams, planPageRequest, pageCount, checkChainPage, checkMempoolPart,
  classifyPagingError, isNewestPage, newestState, DEFAULT_PAGING_STATE,
} from './address-pager';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const C = 'cc'.repeat(32);

const q = (o: Record<string, string>) => (k: string) => (k in o ? o[k] : null);
const tx = (txid: string, height: number | null) => ({
  txid, status: height === null ? { confirmed: false } : { confirmed: true, block_height: height, block_time: height },
}) as any;

describe('parsePagingQuery', () => {
  it('defaults to newest first, page 1', () => {
    expect(parsePagingQuery(q({}))).toEqual({ order: 'desc', page: 1 });
    expect(DEFAULT_PAGING_STATE).toEqual({ order: 'desc', page: 1 });
  });

  it('reads the order and the page number', () => {
    expect(parsePagingQuery(q({ order: 'asc', page: '3' }))).toEqual({ order: 'asc', page: 3 });
    expect(parsePagingQuery(q({ order: 'desc', page: '1' }))).toEqual({ order: 'desc', page: 1 });
    expect(parsePagingQuery(q({ page: '9999999' }))).toEqual({ order: 'desc', page: 9999999 });
  });

  it('anything malformed falls back to the default, value by value', () => {
    for (const page of ['0', '-1', '01', '1.5', '2e3', 'abc', '', '10000000', ' 2']) {
      expect(parsePagingQuery(q({ order: 'asc', page }))).toEqual({ order: 'asc', page: 1 });
    }
    expect(parsePagingQuery(q({ order: 'sideways', page: '4' }))).toEqual({ order: 'desc', page: 4 });
  });
});

describe('pagingQueryParams', () => {
  it('omits every default', () => {
    expect(pagingQueryParams({ order: 'desc', page: 1 })).toEqual({});
  });

  it('writes what differs and round-trips through the parser', () => {
    for (const state of [{ order: 'asc', page: 1 }, { order: 'desc', page: 7 }, { order: 'asc', page: 12 }] as const) {
      const params = pagingQueryParams(state);
      expect(parsePagingQuery((k) => (k in params ? String(params[k]) : null))).toEqual(state);
    }
    expect(pagingQueryParams({ order: 'asc', page: 3 })).toEqual({ order: 'asc', page: 3 });
  });
});

describe('planPageRequest', () => {
  it('page N asks limit rows at offset (N-1)*limit in the chosen order', () => {
    expect(planPageRequest({ order: 'desc', page: 1 }, 25)).toEqual({ order: 'desc', limit: 25, offset: 0, withMempool: true });
    expect(planPageRequest({ order: 'desc', page: 3 }, 25)).toEqual({ order: 'desc', limit: 25, offset: 50, withMempool: false });
    expect(planPageRequest({ order: 'asc', page: 2 }, 10)).toEqual({ order: 'asc', limit: 10, offset: 10, withMempool: false });
  });

  it('the unconfirmed part only on the first page newest first', () => {
    expect(planPageRequest({ order: 'asc', page: 1 }, 25).withMempool).toBe(false);
  });
});

describe('pageCount', () => {
  it('rounds up, and an empty history still has one page', () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(1, 25)).toBe(1);
    expect(pageCount(25, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
    expect(pageCount(60, 25)).toBe(3);
  });
});

describe('state helpers', () => {
  it('only the first page newest first takes live rows', () => {
    expect(isNewestPage({ order: 'desc', page: 1 })).toBe(true);
    expect(isNewestPage({ order: 'desc', page: 2 })).toBe(false);
    expect(isNewestPage({ order: 'asc', page: 1 })).toBe(false);
    expect(newestState()).toEqual({ order: 'desc', page: 1 });
  });
});

describe('checkChainPage', () => {
  const req = (order: 'asc' | 'desc', limit = 25) => ({ order, limit, offset: 0, withMempool: false });

  it('accepts a page in the requested order, ties included', () => {
    expect(checkChainPage([tx(A, 9), tx(B, 9), tx(C, 7)], req('desc'))).toBeNull();
    expect(checkChainPage([tx(A, 7), tx(B, 9)], req('asc'))).toBeNull();
    expect(checkChainPage([], req('asc'))).toBeNull();
  });

  it('refuses a page in the other order', () => {
    expect(checkChainPage([tx(A, 7), tx(B, 9)], req('desc'))).toMatch(/order/);
    expect(checkChainPage([tx(A, 9), tx(B, 7)], req('asc'))).toMatch(/order/);
  });

  it('refuses a page longer than the limit', () => {
    expect(checkChainPage([tx(A, 9), tx(B, 8), tx(C, 7)], req('desc', 2))).toMatch(/limit/);
  });

  it('refuses an unconfirmed row in the confirmed history', () => {
    expect(checkChainPage([tx(A, 9), tx(B, null)], req('desc'))).toMatch(/unconfirmed/);
  });

  it('only unconfirmed rows in the mempool part', () => {
    expect(checkMempoolPart([tx(A, null)])).toBeNull();
    expect(checkMempoolPart([tx(A, 5)])).toMatch(/confirmed/);
  });
});

describe('classifyPagingError', () => {
  const httpError = (status: number, body: unknown) => ({ status, error: body });

  it('501 falls back to the full history', () => {
    expect(classifyPagingError(httpError(501, 'paging needs the rbitcoin upstream'))).toEqual({ kind: 'fallback' });
  });

  it('every other failure is one neutral error; a 400 carries the server text', () => {
    expect(classifyPagingError(httpError(503, 'scripthash spend index: page read budget exceeded'))).toEqual({ kind: 'error', status: 503, detail: null });
    expect(classifyPagingError(httpError(503, 'scripthash spend index: building'))).toEqual({ kind: 'error', status: 503, detail: null });
    expect(classifyPagingError(httpError(400, ' offset must be an integer from 0 to 24420000 '))).toEqual({ kind: 'error', status: 400, detail: 'offset must be an integer from 0 to 24420000' });
    expect(classifyPagingError(httpError(500, 'boom'))).toEqual({ kind: 'error', status: 500, detail: null });
    expect(classifyPagingError(new Error('network'))).toEqual({ kind: 'error', status: null, detail: null });
  });
});
