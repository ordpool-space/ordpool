import logger from '../../logger';

/**
 * rbitcoin refuses an unpaged address or scripthash query whose history is
 * larger than `--max-sh-creates` with 503 and a plain-text body. Source:
 * rbitcoin `ordpool-patched` ef5cb3d, `crates/rbitcoin-store/src/error.rs:103-106`
 * (`scripthash join exceeds --max-sh-creates ({creates} creates, cap {cap})`),
 * mapped to `SERVICE_UNAVAILABLE` in `crates/rbitcoin-esplora/src/server.rs:2398-2400`.
 * electrs answers the same query, so the backend asks electrs for exactly
 * that request instead.
 *
 * Only this refusal is answered by electrs. Every other 503 (`chain view
 * moved`, a reorg hold) and every other error is rbitcoin's real answer and
 * passes through.
 */
export const SH_CREATES_CAP_MARKER = 'exceeds --max-sh-creates';

/** Mount-stripped Esplora paths that run a scripthash join. */
const ADDRESS_ROUTE = /^\/(address|scripthash)\//;

export function isAddressRoute(path: string): boolean {
  return ADDRESS_ROUTE.test(path);
}

/** Whether an answer is rbitcoin's `--max-sh-creates` refusal. */
export function isShCreatesCapRefusal(status: number | undefined, body: unknown): boolean {
  return status === 503 && typeof body === 'string' && body.includes(SH_CREATES_CAP_MARKER);
}

let fallbackCount = 0;

/** Logs one fallback to electrs with its running count, and returns the count. */
export function logShCreatesFallback(source: 'proxy' | 'esplora-api', path: string): number {
  fallbackCount++;
  logger.warn(`rbitcoin max-sh-creates refusal, answered by electrs (${source}) #${fallbackCount}: GET ${path}`);
  return fallbackCount;
}
