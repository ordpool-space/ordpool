import logger from '../../logger';

/**
 * rbitcoin refuses an unpaged address or scripthash query whose history is
 * larger than `--max-sh-creates` with 503 and a plain-text body. Source:
 * rbitcoin `ordpool-patched` ef5cb3d, `crates/rbitcoin-store/src/error.rs:103-106`
 * (`scripthash join exceeds --max-sh-creates ({creates} creates, cap {cap})`),
 * mapped to `SERVICE_UNAVAILABLE` in `crates/rbitcoin-esplora/src/server.rs:2398-2400`.
 * electrs answers the same query, so the backend asks electrs for that
 * request instead, in the form electrs reads (`electrsQuery` in
 * `electrs-proxy-middleware.ts`): `/txs/summary?limit=5000` goes there without
 * its `limit`, because 5000 rows are what electrs answers by itself, and a
 * summary's `after_txid` goes there as a path segment.
 *
 * rbitcoin also answers 503 while it cannot yet serve a large script and
 * electrs can (rbitcoin `largeaddr/totals-fold` 6381380df,
 * `crates/rbitcoin-store/src/error.rs`):
 * - `scripthash totals not yet kept, seeding` (`SH_TOTALS_SEEDING`): the
 *   totals of a tracked script are computed in the background, never inside
 *   a request.
 * - `scripthash spend index: building` and `scripthash spend index: page read
 *   budget exceeded` (`SH_SPEND_REFUSAL_PREFIX` plus `ShSpendRefusal::cause`):
 *   the script's spend history is still filling, or a read of it is larger
 *   than one page budget.
 *
 * Only these refusals are answered by electrs. Every other 503 (`chain view
 * moved`, a reorg hold, `view too far ahead`) and every other error is
 * rbitcoin's real answer and passes through.
 */
export const SH_CREATES_CAP_MARKER = 'exceeds --max-sh-creates';
export const SH_TOTALS_SEEDING_MARKER = 'scripthash totals not yet kept, seeding';
export const SH_SPEND_BUILDING_MARKER = 'scripthash spend index: building';
export const SH_SPEND_PAGE_BUDGET_MARKER = 'scripthash spend index: page read budget exceeded';

/** Every rbitcoin 503 body that electrs answers in its place. */
const ELECTRS_ANSWERS = [SH_CREATES_CAP_MARKER, SH_TOTALS_SEEDING_MARKER, SH_SPEND_BUILDING_MARKER, SH_SPEND_PAGE_BUDGET_MARKER];

/** Mount-stripped Esplora paths that run a scripthash join. */
const ADDRESS_ROUTE = /^\/(address|scripthash)\//;

export function isAddressRoute(path: string): boolean {
  return ADDRESS_ROUTE.test(path);
}

/** Whether an answer is one of rbitcoin's refusals that electrs answers instead (`ELECTRS_ANSWERS`). */
export function isShCreatesCapRefusal(status: number | undefined, body: unknown): boolean {
  return status === 503 && typeof body === 'string' && ELECTRS_ANSWERS.some((marker) => body.includes(marker));
}

let fallbackCount = 0;

/** Logs one fallback to electrs with its running count, and returns the count. */
export function logShCreatesFallback(source: 'proxy' | 'esplora-api', path: string): number {
  fallbackCount++;
  logger.warn(`rbitcoin max-sh-creates refusal, answered by electrs (${source}) #${fallbackCount}: GET ${path}`);
  return fallbackCount;
}
