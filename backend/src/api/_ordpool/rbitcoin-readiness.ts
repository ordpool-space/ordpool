import { Response } from 'express';
import config from '../../config';
import logger from '../../logger';

/**
 * Readiness gate for the Esplora upstream when it is rbitcoin on a unix socket.
 *
 * rbitcoin answers `GET /readyz` on its health listener (`--health-listen`,
 * `crates/rbitcoin-node/src/health.rs`), not on the Esplora socket: 200 "ok"
 * when it follows the chain and its indexes and mempool are usable, otherwise
 * 503 "not ready: <reason>" (after a restart e.g. "not ready: mempool not yet
 * checked against the peer"). While it is not ready its answers can be
 * incomplete, so nothing of ours asks it: the public Esplora routes answer 503
 * "upstream not ready" with Retry-After, and the backend's own Esplora calls
 * (mempool sync, block and address lookups, the OTS poller) fail with
 * `EsploraNotReadyError` and retry on their own schedule.
 *
 * Fail closed: the gate starts not ready, turns ready on the first "ok", and
 * not ready on the first other answer, on two failed polls in a row, or at
 * once when a request on the socket finds no server listening (a restart of
 * rbitcoin, `closeOnSocketGone`).
 *
 * electrs has no `/readyz`, so the gate exists only when
 * `ESPLORA.UNIX_SOCKET_PATH` is set (the socket is how the backend reaches
 * rbitcoin, see `esplora-fetch.ts`).
 */

/** The body of every answer refused because the upstream is not ready. */
export const UPSTREAM_NOT_READY = 'upstream not ready';
/** Retry-After of that answer, in seconds. */
export const NOT_READY_RETRY_AFTER_S = 15;
/** How often `/readyz` is asked. */
export const READYZ_POLL_MS = 5_000;
/** How long one `/readyz` answer may take before the poll counts as failed. */
export const READYZ_TIMEOUT_MS = 2_000;
/** Failed polls in a row (no answer at all) that turn the gate not ready. */
export const READYZ_FAILED_POLLS_LIMIT = 2;
/** rbitcoin's health listener default: `DEFAULT_HEALTH_PORT` 9332 (`crates/rbitcoin-primitives/src/lib.rs`), on loopback. */
export const DEFAULT_READYZ_URL = 'http://127.0.0.1:9332/readyz';

/** An Esplora call refused because the upstream is not ready. */
export class EsploraNotReadyError extends Error {
  constructor() {
    super(UPSTREAM_NOT_READY);
    this.name = 'EsploraNotReadyError';
  }
}

/**
 * Socket errors that mean no server listens on the socket: `ENOENT` (the
 * socket file is gone, as while rbitcoin restarts) and `ECONNREFUSED` (the
 * file is there and nobody accepts).
 */
const SOCKET_GONE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ECONNREFUSED']);

/** Whether `e` (a Node or axios error) is one of `SOCKET_GONE_CODES`. */
export function isSocketGone(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && SOCKET_GONE_CODES.has(code);
}

export class RbitcoinReadiness {
  private ready = false;
  private reason = 'not yet checked';
  private failedPolls = 0;
  private logged: boolean | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;

  constructor(
    readonly url: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  isReady(): boolean { return this.ready; }

  /** Why the gate is not ready ("ok" while it is). */
  why(): string { return this.reason; }

  /** Ask `/readyz` once and update the state from the answer. Never throws. */
  async poll(): Promise<void> {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(new Error(`no answer within ${READYZ_TIMEOUT_MS} ms`)), READYZ_TIMEOUT_MS);
    let status: number;
    let body: string;
    try {
      const res = await this.fetchFn(this.url, { signal: abort.signal });
      status = res.status;
      body = (await res.text()).trim();
    } catch (e) {
      this.failedPolls++;
      if (this.failedPolls >= READYZ_FAILED_POLLS_LIMIT) {
        const cause = abort.signal.aborted ? abort.signal.reason : e;
        this.set(false, `readyz unreachable: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      return;
    } finally {
      clearTimeout(timeout);
    }
    this.failedPolls = 0;
    if (status === 200 && body === 'ok') {
      this.set(true, 'ok');
    } else {
      this.set(false, body || `readyz answered ${status}`);
    }
  }

  /**
   * A request on the socket failed with `e`. When no server listens there
   * (`isSocketGone`) the gate closes now, not at the next poll, and opens
   * again on the next "ok" from `/readyz`. Returns whether it was such a
   * failure, so the caller answers as for a closed gate.
   */
  closeOnSocketGone(e: unknown): boolean {
    if (!isSocketGone(e)) { return false; }
    this.set(false, `no server on the socket (${(e as { code: string }).code})`);
    return true;
  }

  /** Poll now and then every `READYZ_POLL_MS` after each answer. The timer does not keep the process alive. */
  start(): void {
    if (!this.stopped) { return; }
    this.stopped = false;
    const tick = (): void => {
      void this.poll().then(() => {
        if (this.stopped) { return; }
        this.timer = setTimeout(tick, READYZ_POLL_MS);
        this.timer.unref?.();
      });
    };
    tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** One journal line per change of state (the first answer counts as one). */
  private set(ready: boolean, reason: string): void {
    this.ready = ready;
    this.reason = reason;
    if (this.logged === ready) { return; }
    this.logged = ready;
    if (ready) {
      logger.notice(`Esplora upstream ready (${this.url})`);
    } else {
      logger.warn(`Esplora upstream not ready, gating Esplora requests: ${reason}`);
    }
  }
}

let gate: RbitcoinReadiness | null | undefined;

/** The production gate: built from config at first use, null when the upstream is not on a socket. */
export function esploraReadiness(): RbitcoinReadiness | null {
  if (gate === undefined) {
    gate = config.ESPLORA?.UNIX_SOCKET_PATH
      ? new RbitcoinReadiness(config.ESPLORA.READYZ_URL || DEFAULT_READYZ_URL)
      : null;
  }
  return gate;
}

/** Replace the production gate (tests). `undefined` rebuilds it from config at next use. */
export function setEsploraReadiness(g: RbitcoinReadiness | null | undefined): void {
  gate = g;
}

/** Whether Esplora may be asked now. True when there is no gate. */
export function esploraIsReady(): boolean {
  const g = esploraReadiness();
  return g === null || g.isReady();
}

/** `closeOnSocketGone` on the production gate; false when there is no gate. */
export function closeEsploraGateOnSocketGone(e: unknown): boolean {
  return esploraReadiness()?.closeOnSocketGone(e) ?? false;
}

/** Throw `EsploraNotReadyError` while the gate is closed. */
export function assertEsploraReady(): void {
  if (!esploraIsReady()) { throw new EsploraNotReadyError(); }
}

/** The answer to a visitor request refused because the upstream is not ready. */
export function sendNotReady(res: Response): void {
  res.setHeader('Retry-After', String(NOT_READY_RETRY_AFTER_S));
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).type('text/plain').send(UPSTREAM_NOT_READY);
}
