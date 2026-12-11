import {
  PagingState, parsePagingQuery, pagingQueryParams, planPageRequest, buildPageNav, checkChainPage,
  checkMempoolPart, classifyPagingError, parseRetryAfter, isNewestPage, newestState, startState, endState,
  directionLabels, DEFAULT_PAGING_STATE, PageSize,
} from './address-pager';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const C = 'cc'.repeat(32);

const q = (o: Record<string, string>) => (k: string) => (k in o ? o[k] : null);
const tx = (txid: string, height: number | null) => ({
  txid, status: height === null ? { confirmed: false } : { confirmed: true, block_height: height, block_time: height },
}) as any;
const httpError = (status: number, body: unknown, retryAfter: string | null = null) => ({
  status, error: body, headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? retryAfter : null) },
});

describe('parsePagingQuery', () => {
  it('defaults to newest first, 25 per page, no cursor', () => {
    expect(parsePagingQuery(q({}))).toEqual({ order: 'desc', limit: 25, cursor: null });
  });

  it('reads order, limit and each cursor kind', () => {
    expect(parsePagingQuery(q({ order: 'asc', limit: '50', after: A }))).toEqual({ order: 'asc', limit: 50, cursor: { kind: 'after', txid: A } });
    expect(parsePagingQuery(q({ limit: '100', before: B }))).toEqual({ order: 'desc', limit: 100, cursor: { kind: 'before', txid: B } });
    expect(parsePagingQuery(q({ at: 'end' }))).toEqual({ order: 'desc', limit: 25, cursor: { kind: 'end' } });
  });

  it.each([
    ['order', { order: 'ASC' }],
    ['order', { order: 'newest' }],
    ['limit', { limit: '30' }],
    ['limit', { limit: '25.0' }],
    ['limit', { limit: '1000' }],
    ['limit', { limit: '' }],
  ])('a malformed %s falls back to its default (%j)', (_k, o) => {
    expect(parsePagingQuery(q(o))).toEqual(DEFAULT_PAGING_STATE);
  });

  it.each([
    [{ after: 'zz'.repeat(32) }],
    [{ after: A.toUpperCase() }],
    [{ after: A + '0' }],
    [{ before: 'x' }],
    [{ after: A, before: B }],
    [{ after: A, at: 'end' }],
    [{ at: 'start' }],
  ])('an unusable cursor reaches no request: %j is the first page', (o) => {
    expect(parsePagingQuery(q(o)).cursor).toBeNull();
  });
});

describe('pagingQueryParams', () => {
  it('omits every default', () => {
    expect(pagingQueryParams(DEFAULT_PAGING_STATE)).toEqual({});
  });

  it('writes what differs and round-trips through the parser', () => {
    const states: PagingState[] = [
      { order: 'asc', limit: 25, cursor: null },
      { order: 'desc', limit: 50, cursor: { kind: 'after', txid: A } },
      { order: 'asc', limit: 100, cursor: { kind: 'before', txid: B } },
      { order: 'desc', limit: 25, cursor: { kind: 'end' } },
    ];
    expect(pagingQueryParams(states[0])).toEqual({ order: 'asc' });
    expect(pagingQueryParams(states[1])).toEqual({ limit: 50, after: A });
    expect(pagingQueryParams(states[2])).toEqual({ order: 'asc', limit: 100, before: B });
    expect(pagingQueryParams(states[3])).toEqual({ at: 'end' });
    for (const s of states) {
      const p = pagingQueryParams(s) as Record<string, string | number>;
      expect(parsePagingQuery((k) => (k in p ? String(p[k]) : null))).toEqual(s);
    }
  });
});

describe('planPageRequest', () => {
  it('first page: the chosen order, no cursor; the mempool part only newest first', () => {
    expect(planPageRequest({ order: 'desc', limit: 25, cursor: null })).toEqual({ order: 'desc', limit: 25, reverse: false, withMempool: true });
    expect(planPageRequest({ order: 'asc', limit: 50, cursor: null })).toEqual({ order: 'asc', limit: 50, reverse: false, withMempool: false });
  });

  it('forward: the same order after the cursor', () => {
    expect(planPageRequest({ order: 'desc', limit: 25, cursor: { kind: 'after', txid: A } })).toEqual({ order: 'desc', limit: 25, afterTxid: A, reverse: false, withMempool: false });
  });

  it('backward: the opposite order after the cursor, reversed', () => {
    expect(planPageRequest({ order: 'desc', limit: 25, cursor: { kind: 'before', txid: A } })).toEqual({ order: 'asc', limit: 25, afterTxid: A, reverse: true, withMempool: false });
    expect(planPageRequest({ order: 'asc', limit: 100, cursor: { kind: 'before', txid: B } })).toEqual({ order: 'desc', limit: 100, afterTxid: B, reverse: true, withMempool: false });
  });

  it('the far end: the first page of the opposite order, reversed', () => {
    expect(planPageRequest({ order: 'desc', limit: 25, cursor: { kind: 'end' } })).toEqual({ order: 'asc', limit: 25, reverse: true, withMempool: false });
    expect(planPageRequest({ order: 'asc', limit: 25, cursor: { kind: 'end' } })).toEqual({ order: 'desc', limit: 25, reverse: true, withMempool: false });
  });
});

describe('buildPageNav', () => {
  // a page size of 2 keeps the rows readable; the logic does not depend on the offered sizes
  const s = (cursor: PagingState['cursor'], limit = 2): PagingState => ({ order: 'desc', limit: limit as PageSize, cursor });

  it('first page, full: forward after the last row, no backward', () => {
    const nav = buildPageNav(s(null), [tx(A, 9), tx(B, 8)]);
    expect(nav.rows.map((t) => t.txid)).toEqual([A, B]);
    expect(nav.forward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'after', txid: B } });
    expect(nav.backward).toBeNull();
  });

  it('a page shorter than the limit is the end in that direction', () => {
    expect(buildPageNav(s(null), [tx(A, 9)]).forward).toBeNull();
    expect(buildPageNav(s({ kind: 'after', txid: C }), [tx(A, 9)]).forward).toBeNull();
  });

  it('a forward page offers backward before its first row', () => {
    const nav = buildPageNav(s({ kind: 'after', txid: C }), [tx(A, 9), tx(B, 8)]);
    expect(nav.backward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'before', txid: A } });
    expect(nav.forward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'after', txid: B } });
  });

  it('a backward page is reversed into display order; short means the start', () => {
    // asked ascending after C: B (older side first) then A
    const full = buildPageNav(s({ kind: 'before', txid: C }), [tx(B, 8), tx(A, 9)]);
    expect(full.rows.map((t) => t.txid)).toEqual([A, B]);
    expect(full.backward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'before', txid: A } });
    expect(full.forward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'after', txid: B } });
    const short = buildPageNav(s({ kind: 'before', txid: C }), [tx(A, 9)]);
    expect(short.backward).toBeNull();
    expect(short.forward).not.toBeNull();
  });

  it('the far end: reversed, nothing forward, backward only when full', () => {
    const full = buildPageNav(s({ kind: 'end' }), [tx(B, 1), tx(A, 2)]);
    expect(full.rows.map((t) => t.txid)).toEqual([A, B]);
    expect(full.forward).toBeNull();
    expect(full.backward).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'before', txid: A } });
    expect(buildPageNav(s({ kind: 'end' }), [tx(A, 2)]).backward).toBeNull();
  });

  it('jumps: the start is offered off the start page, the end off the end page', () => {
    expect(buildPageNav(s(null), [tx(A, 9), tx(B, 8)]).start).toBeNull();
    expect(buildPageNav(s(null), [tx(A, 9), tx(B, 8)]).end).toEqual({ order: 'desc', limit: 2, cursor: { kind: 'end' } });
    expect(buildPageNav(s(null), [tx(A, 9)]).end).toBeNull();
    expect(buildPageNav(s({ kind: 'end' }), [tx(B, 1), tx(A, 2)]).end).toBeNull();
    expect(buildPageNav(s({ kind: 'end' }), [tx(B, 1), tx(A, 2)]).start).toEqual({ order: 'desc', limit: 2, cursor: null });
  });

  it('an empty page offers no step, only the jump back to the start', () => {
    const nav = buildPageNav(s({ kind: 'after', txid: C }), []);
    expect([nav.forward, nav.backward]).toEqual([null, null]);
    expect(nav.start).toEqual({ order: 'desc', limit: 2, cursor: null });
  });
});

describe('state helpers', () => {
  it('only the first page newest first takes live rows', () => {
    expect(isNewestPage({ order: 'desc', limit: 50, cursor: null })).toBe(true);
    expect(isNewestPage({ order: 'asc', limit: 25, cursor: null })).toBe(false);
    expect(isNewestPage({ order: 'desc', limit: 25, cursor: { kind: 'after', txid: A } })).toBe(false);
    expect(isNewestPage({ order: 'desc', limit: 25, cursor: { kind: 'end' } })).toBe(false);
  });

  it('newest, start and end keep the page size', () => {
    const s: PagingState = { order: 'asc', limit: 100, cursor: { kind: 'after', txid: A } };
    expect(newestState(s)).toEqual({ order: 'desc', limit: 100, cursor: null });
    expect(startState(s)).toEqual({ order: 'asc', limit: 100, cursor: null });
    expect(endState(s)).toEqual({ order: 'asc', limit: 100, cursor: { kind: 'end' } });
  });

  it('labels follow the direction', () => {
    expect(directionLabels('desc')).toEqual({ backward: 'Newer', forward: 'Older', start: 'Newest', end: 'Oldest' });
    expect(directionLabels('asc')).toEqual({ backward: 'Older', forward: 'Newer', start: 'Oldest', end: 'Newest' });
  });
});

describe('checkChainPage', () => {
  const req = (order: 'asc' | 'desc', limit = 3, afterTxid?: string) => ({ order, limit, afterTxid, reverse: false, withMempool: false });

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

  it('refuses a page that repeats its own cursor', () => {
    expect(checkChainPage([tx(A, 9), tx(B, 8)], req('desc', 3, A))).toMatch(/cursor/);
  });

  it('only unconfirmed rows in the mempool part', () => {
    expect(checkMempoolPart([tx(A, null)])).toBeNull();
    expect(checkMempoolPart([tx(A, null), tx(B, 3)])).toMatch(/confirmed/);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0);
  it('reads delay seconds and an HTTP date', () => {
    expect(parseRetryAfter('5', now)).toBe(5);
    expect(parseRetryAfter('Fri, 11 Dec 2026 12:00:30 GMT', now)).toBe(30);
  });
  it('null when absent or unreadable, never negative', () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter('-3', now)).toBeNull();
    expect(parseRetryAfter('Fri, 11 Dec 2026 11:00:00 GMT', now)).toBe(0);
  });
});

describe('classifyPagingError', () => {
  const now = 0;
  it('501 falls back to the full history', () => {
    expect(classifyPagingError(httpError(501, 'paging needs the rbitcoin upstream'), now)).toEqual({ kind: 'fallback' });
  });

  it('each spend index state of a 503', () => {
    expect(classifyPagingError(httpError(503, 'scripthash spend index: building', '20'), now)).toEqual({ kind: 'building', retryAfterS: 20 });
    expect(classifyPagingError(httpError(503, 'scripthash spend index: page read budget exceeded'), now)).toEqual({ kind: 'budget' });
    expect(classifyPagingError(httpError(503, 'scripthash spend index: view too far ahead', '2'), now)).toEqual({ kind: 'ahead', retryAfterS: 2 });
  });

  it('any other 503 is busy, with its Retry-After', () => {
    expect(classifyPagingError(httpError(503, 'busy, retry shortly', '5'), now)).toEqual({ kind: 'busy', retryAfterS: 5 });
    expect(classifyPagingError(httpError(503, 'scripthash spend index: something new'), now)).toEqual({ kind: 'busy', retryAfterS: null });
    expect(classifyPagingError(httpError(503, null), now)).toEqual({ kind: 'busy', retryAfterS: null });
  });

  it('400 is a defect on our side and carries the server text', () => {
    expect(classifyPagingError(httpError(400, 'limit must be an integer from 1 to 1000'), now)).toEqual({ kind: 'defect', message: 'limit must be an integer from 1 to 1000' });
    expect(classifyPagingError(httpError(400, 'order must be asc or desc'), now)).toEqual({ kind: 'defect', message: 'order must be asc or desc' });
  });

  it('anything else is an error', () => {
    expect(classifyPagingError(httpError(500, 'x'), now)).toEqual({ kind: 'error', status: 500 });
    expect(classifyPagingError(httpError(0, { type: 'error' }), now)).toEqual({ kind: 'error', status: 0 });
    expect(classifyPagingError(new Error('boom'), now)).toEqual({ kind: 'error', status: null });
  });
});
