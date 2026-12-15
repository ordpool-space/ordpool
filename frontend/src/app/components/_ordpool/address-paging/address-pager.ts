import { Transaction } from '@interfaces/electrs.interface';

/**
 * Numbered paging of an address history (`ORDPOOL_ADDRESS_PAGING`), pure.
 *
 * The server pages the confirmed history with
 * `GET /api/address/<a>/txs/chain?order=<asc|desc>&limit=<n>&offset=<k>`
 * (rbitcoin): `limit` rows from position `offset` in that order. Page N
 * of size S is offset (N-1)*S. The number of pages comes from the address's
 * confirmed transaction count (`chain_stats.tx_count`), so the page knows
 * its position and the last page. The unconfirmed part (`/txs/mempool`) is
 * shown above the first page newest first and counts toward no offset.
 *
 * URL state (FAMILY_UX "list state", defaults omitted): `order=asc` (desc is
 * the default) and `page=<n>` (1 is the default). Anything else falls back to
 * the default, so no unvalidated value reaches a request.
 */

export type PagingOrder = 'asc' | 'desc';

export interface PagingState {
  order: PagingOrder;
  /** 1-based. */
  page: number;
}

export const DEFAULT_PAGING_STATE: PagingState = { order: 'desc', page: 1 };

/** A page number as the URL carries it: no sign, no leading zero, at most seven digits. */
const PAGE = /^[1-9][0-9]{0,6}$/;

/** Reads the paging state from the query string; `get` is `ParamMap.get`. */
export function parsePagingQuery(get: (key: string) => string | null): PagingState {
  const order: PagingOrder = get('order') === 'asc' ? 'asc' : 'desc';
  const raw = get('page');
  const page = raw !== null && PAGE.test(raw) ? Number(raw) : DEFAULT_PAGING_STATE.page;
  return { order, page };
}

/** The query params of a state, defaults omitted; for `[queryParams]` or `router.navigate`. */
export function pagingQueryParams(state: PagingState): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (state.order !== DEFAULT_PAGING_STATE.order) { params.order = state.order; }
  if (state.page !== DEFAULT_PAGING_STATE.page) { params.page = state.page; }
  return params;
}

export interface PageRequest {
  order: PagingOrder;
  limit: number;
  offset: number;
  /** Fetch the unconfirmed part (`/txs/mempool`) to show above the page. */
  withMempool: boolean;
}

export function planPageRequest(state: PagingState, pageSize: number): PageRequest {
  return {
    order: state.order,
    limit: pageSize,
    offset: (state.page - 1) * pageSize,
    withMempool: isNewestPage(state),
  };
}

/** The pages a history of `total` confirmed rows fills; an empty history still has one. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** Only this page takes live rows; on every other page a new transaction is announced instead. */
export function isNewestPage(state: PagingState): boolean {
  return state.order === 'desc' && state.page === 1;
}

export function newestState(): PagingState {
  return { ...DEFAULT_PAGING_STATE };
}

/**
 * Whether an answer is a page of the request: confirmed rows only, block
 * heights monotone in the asked order, at most `limit` rows. An upstream that
 * ignores `order` or `limit` fails here, and the page shows an error instead
 * of a wrong history. Returns what is wrong, or null.
 */
export function checkChainPage(answer: Transaction[], request: PageRequest): string | null {
  if (answer.length > request.limit) {
    return `the page has ${answer.length} rows, more than the limit of ${request.limit}`;
  }
  if (answer.some((t) => !t.status?.confirmed)) {
    return 'the confirmed history holds an unconfirmed row';
  }
  for (let i = 1; i < answer.length; i++) {
    const prev = answer[i - 1].status.block_height;
    const cur = answer[i].status.block_height;
    if (request.order === 'desc' ? cur > prev : cur < prev) {
      return `the page is not in ${request.order === 'desc' ? 'descending' : 'ascending'} block order`;
    }
  }
  return null;
}

export function checkMempoolPart(answer: Transaction[]): string | null {
  return answer.some((t) => t.status?.confirmed) ? 'the unconfirmed part holds a confirmed row' : null;
}

export type PagingProblem =
  /** 501: the upstream cannot page; the full history is shown instead. */
  | { kind: 'fallback' }
  /** The page could not be loaded. `detail` is a 400's server text or what is wrong with the answer. */
  | { kind: 'error'; status: number | null; detail: string | null };

interface HttpLikeError {
  status?: number;
  error?: unknown;
}

/** Sorts a failed page request into what the page shows. */
export function classifyPagingError(err: unknown): PagingProblem {
  const e = (err ?? {}) as HttpLikeError;
  const status = typeof e.status === 'number' ? e.status : null;
  if (status === 501) {
    return { kind: 'fallback' };
  }
  const body = typeof e.error === 'string' ? e.error.trim() : '';
  return { kind: 'error', status, detail: status === 400 && body ? body : null };
}
