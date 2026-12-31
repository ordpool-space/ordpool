import { Page, Route } from '@playwright/test';
import template from './fixtures/tx_f606e93c310a9d5b3ba6f997632439fa12142656628b27969f8284e12d1d01e7.json';

/**
 * The address page's outside world for the paging checks, answered in the
 * browser: the address (`/api/address/<a>`), its numbered pages
 * (`/txs/chain?order=&limit=&offset=`, the server contract the backend's
 * Esplora proxy forwards to rbitcoin), its unconfirmed part (`/txs/mempool`),
 * the upstream unpaged history (`/txs`, for the 501 fallback), the first-seen
 * times and the mempool websocket. The dev server has no proxy and the browser
 * is offline, so no request leaves the machine.
 *
 * Every row has the shape of a captured Esplora `/tx/<txid>` answer:
 * `fixtures/tx_f606e93c...json`, copied from
 * `ordpool-parser/testdata/` (a mainnet transaction paying the address below
 * at height 969829). The history is that transaction with a synthetic txid
 * per row and two rows per block, newest first.
 */

export const ADDRESS = template.vout[0].scriptpubkey_address;
/**
 * An address without any transaction: a synthetic P2WPKH whose hash is
 * sha256('ordpool e2e paging: an address without transactions'), first 20
 * bytes; no key exists for it.
 */
export const EMPTY_ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';
export const CONFIRMED = 60;
export const UNCONFIRMED = 2;

type Tx = Omit<typeof template, 'status'> & { status: { confirmed: boolean; block_height?: number; block_hash?: string; block_time?: number } };

const txid = (prefix: string, n: number) => prefix + n.toString(16).padStart(64 - prefix.length, '0');

/** The confirmed history, newest first: rows 0 and 1 share the newest block. */
export const HISTORY: Tx[] = Array.from({ length: CONFIRMED }, (_, i) => ({
  ...template,
  txid: txid('c0ffee', i),
  status: { ...template.status, block_height: template.status.block_height - Math.floor(i / 2), block_time: template.status.block_time - Math.floor(i / 2) * 600 },
}));

export const MEMPOOL: Tx[] = Array.from({ length: UNCONFIRMED }, (_, i) => ({
  ...template,
  txid: txid('beef', i),
  status: { confirmed: false },
}));

export type ChainAnswer = 'ok' | 'unavailable' | 'unpaged' | 'wrong-order';

/** ITEMS_PER_PAGE as production sets it (config:defaults:ordpool). */
export const PAGE_SIZE = 25;

export interface PagingVisit {
  /** ORDPOOL_ADDRESS_PAGING; on by default. */
  paging?: boolean;
  /** What `/txs/chain` answers: a page, a 503, a 501, or a page in the wrong order. */
  chain?: ChainAnswer;
  /** Answer `chain` once, then pages. */
  once?: boolean;
  /** Hold every `/txs/chain` answer until the returned release is called. */
  hold?: boolean;
}

export interface Harness {
  /** Every `/txs/chain` request, as path and query. */
  chainRequests: string[];
  /** Every request below `/api/address/`, as path and query. */
  addressRequests: string[];
  /** Sends the page a websocket message, as the backend does for a live transaction or a new block. */
  send: (message: unknown) => void;
  /** Every request to `/api` this harness has no answer for. */
  unanswered: string[];
  release: () => void;
}

/** The upstream unpaged history's continuation: the rows after `after`, newest first, at most `limit`. */
function rowsAfter(history: Tx[], limit: number, after: string): Tx[] {
  const start = history.findIndex((t) => t.txid === after) + 1;
  return history.slice(start, start + limit);
}

/** The page the server contract defines: `limit` rows from position `offset` in `order`. */
function offsetPage(history: Tx[], order: string, limit: number, offset: number): Tx[] {
  const list = order === 'asc' ? history.slice().reverse() : history;
  return list.slice(offset, offset + limit);
}

export async function setUpPaging(page: Page, { paging = true, chain = 'ok', once = false, hold = false }: PagingVisit = {}): Promise<Harness> {
  const harness: Harness = { chainRequests: [], addressRequests: [], unanswered: [], send: () => { throw new Error('the page has no websocket yet'); }, release: () => undefined };
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/address/')) { harness.addressRequests.push(url.pathname + url.search); }
  });
  let gate = Promise.resolve();
  if (hold) {
    gate = new Promise<void>((resolve) => { harness.release = resolve; });
  }
  let failures = once ? 1 : Infinity;

  await page.addInitScript((on) => {
    const w = window as unknown as { __env?: Record<string, unknown> };
    // HISTORICAL_PRICE off: the fiat column is not what these checks look at.
    w.__env = { ...(w.__env || {}), ORDPOOL_ADDRESS_PAGING: on.paging, ITEMS_PER_PAGE: on.size, HISTORICAL_PRICE: false };
  }, { paging, size: PAGE_SIZE });

  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    ws.onMessage(() => undefined);
    // `loadingIndicators: {}` is the backend's idle state.
    ws.send(JSON.stringify({ loadingIndicators: {} }));
    harness.send = (message) => ws.send(JSON.stringify(message));
  });

  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  // Registered first, so every specific route below wins over it.
  await page.route('**/api/**', (route) => {
    harness.unanswered.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not in the paging harness' });
  });

  await page.route('**/api/v1/transaction-times**', (route) => {
    const ids = new URL(route.request().url()).searchParams.getAll('txId[]');
    return json(route, ids.map((_, i) => template.status.block_time + 600 + i));
  });

  await page.route(/\/api\/address\/[^/?]+(\?.*)?$/, (route) => {
    const address = new URL(route.request().url()).pathname.split('/')[3];
    const empty = address === EMPTY_ADDRESS;
    const stats = (txCount: number) => ({ funded_txo_count: txCount, funded_txo_sum: txCount * 294, spent_txo_count: 0, spent_txo_sum: 0, tx_count: txCount });
    return json(route, { address, chain_stats: stats(empty ? 0 : CONFIRMED), mempool_stats: stats(empty ? 0 : UNCONFIRMED) });
  });

  await page.route(/\/api\/address\/[^/]+\/utxo/, (route) => json(route, []));

  // The balance chart's summary (`AddressTxSummary[]`), newest first, each row paying the output's value.
  await page.route(/\/api\/address\/[^/]+\/txs\/summary/, (route) => {
    const empty = route.request().url().includes(EMPTY_ADDRESS);
    return json(route, empty ? [] : HISTORY.map((t) => ({ txid: t.txid, value: t.vout[0].value, height: t.status.block_height ?? null, time: t.status.block_time ?? null })));
  });

  // Outspends of the shown rows (`Outspend[][]`): one unspent entry per output.
  await page.route(/\/api\/txs\/outspends/, (route) => {
    const txids = (new URL(route.request().url()).searchParams.get('txids') ?? '').split(',').filter(Boolean);
    return json(route, txids.map(() => template.vout.map(() => ({ spent: false }))));
  });

  await page.route(/\/api\/address\/[^/]+\/txs\/mempool/, (route) => {
    const empty = route.request().url().includes(EMPTY_ADDRESS);
    return json(route, empty ? [] : MEMPOOL);
  });

  // The upstream unpaged history (electrs `/txs`): unconfirmed first, then 25 confirmed, `after_txid` continues.
  await page.route(/\/api\/address\/[^/]+\/txs(\?.*)?$/, (route) => {
    const after = new URL(route.request().url()).searchParams.get('after_txid') ?? undefined;
    return json(route, after ? rowsAfter(HISTORY, 25, after) : [...MEMPOOL, ...HISTORY.slice(0, 25)]);
  });

  await page.route(/\/api\/address\/[^/]+\/txs\/chain/, async (route) => {
    const url = new URL(route.request().url());
    harness.chainRequests.push(url.pathname.replace(/^.*\/txs\/chain/, '/txs/chain') + url.search);
    await gate;
    const address = url.pathname.split('/')[3];
    const order = url.searchParams.get('order') ?? 'desc';
    const limit = Number(url.searchParams.get('limit') ?? '25');
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const answer = failures > 0 ? chain : 'ok';
    if (answer !== 'ok') { failures--; }
    if (answer === 'unpaged') {
      return route.fulfill({ status: 501, contentType: 'text/plain', body: 'paging needs the rbitcoin upstream' });
    }
    if (answer === 'unavailable') {
      return route.fulfill({ status: 503, contentType: 'text/plain', body: 'scripthash spend index: page read budget exceeded' });
    }
    const history = address === EMPTY_ADDRESS ? [] : HISTORY;
    const rows = offsetPage(history, order, limit, offset);
    return json(route, answer === 'wrong-order' ? rows.slice().reverse() : rows);
  });

  return harness;
}

/** The txids the transaction list shows, top to bottom. */
export async function shownTxids(page: Page): Promise<string[]> {
  const hrefs = await page.locator('app-transactions-list .tx-page-container a.tx-link').evaluateAll(
    (links) => links.map((a) => a.getAttribute('href') ?? ''),
  );
  return hrefs.map((h) => h.split('/').pop() ?? '');
}

export const ids = (txs: Tx[]) => txs.map((t) => t.txid);
