import { Transaction } from '@interfaces/electrs.interface';

/**
 * Keyset paging of an address history (`ORDPOOL_ADDRESS_PAGING`), pure.
 *
 * The server pages the confirmed history with
 * `GET /api/address/<a>/txs/chain[/<txid>]?order=<asc|desc>&limit=<n>`: the
 * page after `<txid>` in that order. Ascending is the exact reverse of
 * descending, so a page BEFORE a txid is the page after it in the opposite
 * order, reversed, and the far end of the history is the first page of the
 * opposite order, reversed. A cursor does not know its position, so nothing
 * here computes one.
 *
 * URL state (FAMILY_UX "list state", defaults omitted): `order=asc` (desc is
 * the default), `limit=50|100` (25 is the default), and one of `after=<txid>`,
 * `before=<txid>`, `at=end`. Anything else falls back to the default, so no
 * unvalidated value reaches a request.
 */

export type PagingOrder = 'asc' | 'desc';
export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = typeof PAGE_SIZES[number];

export type PagingCursor =
  | { kind: 'after'; txid: string }
  | { kind: 'before'; txid: string }
  | { kind: 'end' };

export interface PagingState {
  order: PagingOrder;
  limit: PageSize;
  /** null: the first page in `order`. */
  cursor: PagingCursor | null;
}

export const DEFAULT_PAGING_STATE: PagingState = { order: 'desc', limit: 25, cursor: null };

const TXID = /^[0-9a-f]{64}$/;

/** Reads the paging state from the query string; `get` is `ParamMap.get`. */
export function parsePagingQuery(get: (key: string) => string | null): PagingState {
  const order: PagingOrder = get('order') === 'asc' ? 'asc' : 'desc';
  const limitRaw = get('limit');
  const limit = PAGE_SIZES.find((n) => String(n) === limitRaw) ?? DEFAULT_PAGING_STATE.limit;
  const after = get('after');
  const before = get('before');
  const at = get('at');
  const given = [after, before, at].filter((v) => v !== null).length;
  let cursor: PagingCursor | null = null;
  if (given === 1) {
    if (after !== null && TXID.test(after)) {
      cursor = { kind: 'after', txid: after };
    } else if (before !== null && TXID.test(before)) {
      cursor = { kind: 'before', txid: before };
    } else if (at === 'end') {
      cursor = { kind: 'end' };
    }
  }
  return { order, limit, cursor };
}

/** The query params of a state, defaults omitted; for `[queryParams]` of a router link. */
export function pagingQueryParams(state: PagingState): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (state.order !== DEFAULT_PAGING_STATE.order) { params.order = state.order; }
  if (state.limit !== DEFAULT_PAGING_STATE.limit) { params.limit = state.limit; }
  if (state.cursor?.kind === 'after') { params.after = state.cursor.txid; }
  if (state.cursor?.kind === 'before') { params.before = state.cursor.txid; }
  if (state.cursor?.kind === 'end') { params.at = 'end'; }
  return params;
}

export interface PageRequest {
  order: PagingOrder;
  limit: number;
  /** The path cursor of `/txs/chain/<txid>`; absent on a first page. */
  afterTxid?: string;
  /** Reverse the answer into display order. */
  reverse: boolean;
  /** Fetch the unconfirmed part (`/txs/mempool`) to show above the page. */
  withMempool: boolean;
}

const opposite = (order: PagingOrder): PagingOrder => (order === 'asc' ? 'desc' : 'asc');

export function planPageRequest(state: PagingState): PageRequest {
  const { order, limit, cursor } = state;
  if (cursor === null) {
    return { order, limit, reverse: false, withMempool: order === 'desc' };
  }
  if (cursor.kind === 'after') {
    return { order, limit, afterTxid: cursor.txid, reverse: false, withMempool: false };
  }
  if (cursor.kind === 'before') {
    return { order: opposite(order), limit, afterTxid: cursor.txid, reverse: true, withMempool: false };
  }
  return { order: opposite(order), limit, reverse: true, withMempool: false };
}

export interface PageNav {
  /** The confirmed rows in display order. */
  rows: Transaction[];
  /** The next page in the chosen order, null at the end. */
  forward: PagingState | null;
  /** The previous page, null at the start. */
  backward: PagingState | null;
  /** The first page, null when this is it. */
  start: PagingState | null;
  /** The far end, null when this is it. */
  end: PagingState | null;
}

/**
 * The rows of an answer in display order, and where each control leads. A page
 * shorter than the limit is the end in the direction it was asked in.
 */
export function buildPageNav(state: PagingState, answer: Transaction[]): PageNav {
  const { order, limit, cursor } = state;
  const request = planPageRequest(state);
  const rows = request.reverse ? answer.slice().reverse() : answer;
  const full = answer.length >= limit;
  const first = rows[0]?.txid;
  const last = rows[rows.length - 1]?.txid;

  let hasForward: boolean;
  let hasBackward: boolean;
  if (cursor === null) {
    hasForward = full; hasBackward = false;
  } else if (cursor.kind === 'after') {
    hasForward = full; hasBackward = true;
  } else if (cursor.kind === 'before') {
    hasForward = true; hasBackward = full;
  } else {
    hasForward = false; hasBackward = full;
  }

  const forward = hasForward && last ? { order, limit, cursor: { kind: 'after' as const, txid: last } } : null;
  const backward = hasBackward && first ? { order, limit, cursor: { kind: 'before' as const, txid: first } } : null;
  const start = cursor === null ? null : startState(state);
  const atEnd = cursor?.kind === 'end' || (cursor === null && !hasForward);
  return { rows, forward, backward, start, end: atEnd ? null : endState(state) };
}

/** Only this page takes live rows; on every other page a new transaction is announced instead. */
export function isNewestPage(state: PagingState): boolean {
  return state.order === 'desc' && state.cursor === null;
}

export function newestState(state: PagingState): PagingState {
  return { order: 'desc', limit: state.limit, cursor: null };
}

export function startState(state: PagingState): PagingState {
  return { order: state.order, limit: state.limit, cursor: null };
}

export function endState(state: PagingState): PagingState {
  return { order: state.order, limit: state.limit, cursor: { kind: 'end' } };
}

/** Button words: backward and forward steps, start and end jumps, in the chosen order. */
export function directionLabels(order: PagingOrder): { backward: string; forward: string; start: string; end: string } {
  return order === 'desc'
    ? { backward: 'Newer', forward: 'Older', start: 'Newest', end: 'Oldest' }
    : { backward: 'Older', forward: 'Newer', start: 'Oldest', end: 'Newest' };
}

/**
 * Whether an answer is a page of the request: confirmed rows only, block
 * heights monotone in the asked order, at most `limit` rows, and not the
 * cursor itself. An upstream that ignores `order`, `limit` or the cursor fails
 * here, and the page shows an error instead of a wrong history. Returns what
 * is wrong, or null.
 */
export function checkChainPage(answer: Transaction[], request: PageRequest): string | null {
  if (answer.length > request.limit) {
    return `the page has ${answer.length} rows, more than the limit of ${request.limit}`;
  }
  if (answer.some((t) => !t.status?.confirmed)) {
    return 'the confirmed history holds an unconfirmed row';
  }
  if (request.afterTxid && answer.some((t) => t.txid === request.afterTxid)) {
    return 'the page repeats its own cursor';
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

/** Seconds until a retry from a `Retry-After` value (delay seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | null {
  if (value === null || value === undefined) { return null; }
  const v = value.trim();
  if (/^[0-9]+$/.test(v)) { return Number(v); }
  const at = Date.parse(v);
  if (!/[a-z]/i.test(v) || Number.isNaN(at)) { return null; }
  return Math.max(0, Math.ceil((at - nowMs) / 1000));
}

export type PagingProblem =
  /** 501: the upstream cannot page; the full history is shown instead. */
  | { kind: 'fallback' }
  /** The spend index is still being built: a calm notice, not an error. */
  | { kind: 'building'; retryAfterS: number | null }
  /** The page would read too much: a smaller page or the other direction helps. */
  | { kind: 'budget' }
  /** The index has not caught up with the view yet. */
  | { kind: 'ahead'; retryAfterS: number | null }
  /** Any other 503. */
  | { kind: 'busy'; retryAfterS: number | null }
  /** 400: our request was wrong; the server text says how. */
  | { kind: 'defect'; message: string }
  /** The answer is not a page of the request (`checkChainPage`). */
  | { kind: 'mismatch'; message: string }
  | { kind: 'error'; status: number | null };

const SPEND_INDEX_PREFIX = 'scripthash spend index: ';

interface HttpLikeError {
  status?: number;
  error?: unknown;
  headers?: { get(name: string): string | null };
}

/** Sorts a failed page request into what the page shows. */
export function classifyPagingError(err: unknown, nowMs: number): PagingProblem {
  const e = (err ?? {}) as HttpLikeError;
  const status = typeof e.status === 'number' ? e.status : null;
  const body = typeof e.error === 'string' ? e.error.trim() : '';
  const retryAfterS = parseRetryAfter(e.headers?.get?.('Retry-After'), nowMs);
  if (status === 501) {
    return { kind: 'fallback' };
  }
  if (status === 503) {
    if (body.startsWith(SPEND_INDEX_PREFIX)) {
      const reason = body.slice(SPEND_INDEX_PREFIX.length);
      if (reason === 'building') { return { kind: 'building', retryAfterS }; }
      if (reason === 'page read budget exceeded') { return { kind: 'budget' }; }
      if (reason === 'view too far ahead') { return { kind: 'ahead', retryAfterS }; }
    }
    return { kind: 'busy', retryAfterS };
  }
  if (status === 400) {
    return { kind: 'defect', message: body };
  }
  return { kind: 'error', status };
}
