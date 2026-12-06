import logger from '../logger';
import ordpoolOtsRepository from '../repositories/OrdpoolOtsRepository';
import ordpoolOtsTxidSet from './ordpool-ots-txid-set';
import { OTS_OUTBOUND_USER_AGENT } from './ordpool-ots-user-agent';
import { getOtsCalendars, OtsCalendar as ConfiguredCalendar } from './explorer/_ordpool/ots-calendars-config';
import { fetchWithTimeout } from './ordpool-fetch';
import { esploraFetch } from './_ordpool/esplora-fetch';
import config from '../config';
import { extractMerkleRoot, looksLikeCalendarCommit, ElectrsTxLite } from './ordpool-ots-backfill';

/**
 * One known OTS calendar -- loaded from ots-calendars.json via the shared
 * config module so the poller, backfill, proxy whitelist, and frontend
 * stamp picker all see the same set. Add a calendar by editing the JSON,
 * not by editing this file.
 *
 * `nickname` is the display name AND the stable DB key (column
 * ordpool_stats_ots.calendar). The calendar's JSON RPC endpoint expects a
 * trailing slash on the base URL; the loader strips trailing slashes, so
 * we append '/' here when reading.
 */
export interface OtsCalendar {
  nickname: string;
  url: string;        // base URL ending in '/'
}

function withTrailingSlash(c: ConfiguredCalendar): OtsCalendar {
  return { nickname: c.nickname, url: c.url.endsWith('/') ? c.url : c.url + '/' };
}

function knownCalendars(): OtsCalendar[] {
  return getOtsCalendars().map(withTrailingSlash);
}

/**
 * Backwards-compatible export so tests / callers can do
 *   `KNOWN_CALENDARS.find(c => c.nickname === 'alice')`.
 * Computed lazily on every property access; safe even before fs/JSON load
 * completes.
 */
export const KNOWN_CALENDARS = new Proxy([] as OtsCalendar[], {
  get(_target, prop) {
    const arr = knownCalendars();
    const v = (arr as any)[prop];
    return typeof v === 'function' ? v.bind(arr) : v;
  },
}) as unknown as OtsCalendar[];

/**
 * Shape of a single entry in the calendar's `transactions[]` array. The
 * server filters server-side to confirmations > 0 so every entry here is
 * confirmed; mempool/pending data lives in `most_recent_tx` on the parent
 * response (see CalendarResponse below). See opentimestamps-server's
 * `otsserver/rpc.py:225-227` for the source-of-truth shape.
 */
export interface CalendarTransaction {
  txid: string;
  blockhash?: string;
  blockheight?: number;
  blocktime?: number;
  confirmations: number;
  fee: number;            // negative sats in the raw JSON; we normalise to positive on insert
  feerate?: string | number;
}

export interface CalendarResponse {
  version?: string;
  pending_commitments?: string;          // human-readable string with commas
  txs_waiting_for_confirmation?: number;
  most_recent_tx?: string;               // either a hex txid or 'None'
  tip?: string;                          // 64-char hex of current Merkle tip
  block_height?: number;
  transactions?: CalendarTransaction[];
}

/** Result of one poll cycle, useful for the test suite + future telemetry. */
export interface PollResult {
  calendar: string;
  ok: boolean;
  errorMessage?: string;
  newConfirmed: number;
  newPending: number;
  upgraded: number;
  totalSeen: number;
}

/**
 * Default poll cadence. Calendars aggregate and commit on a far slower rhythm
 * than this, and they are unpaid third parties, so a tighter loop mostly buys
 * request volume: four calendars at one minute is ~5.7k requests/day each.
 *
 * The cost of the slower cadence is bounded. Confirmed commitments stay in the
 * calendar's confirmed batch and are picked up whenever we next look, so
 * nothing durable is missed. What can slip past is an unconfirmed commitment
 * that is RBF-replaced between two polls: the calendar exposes only the latest
 * via `most_recent_tx`, so an intermediate version is flagged only if a poll
 * lands while it is current. Those versions never confirm, so the loss is a
 * transient mempool flag, not on-chain data.
 */
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12 * 1000;

class OrdpoolOtsPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private intervalMs = DEFAULT_INTERVAL_MS;
  private inFlight = false;          // de-overlap if a poll runs long
  // Calendar requests go out over the network, electrs requests over its
  // unix socket when one is configured (`esplora-fetch.ts`).
  private fetchImpl: typeof fetch = (...args) => esploraFetch(...args);

  /** Test-only: swap in a deterministic fetch. */
  setFetch(impl: typeof fetch): void {
    this.fetchImpl = impl;
  }

  /** Start the periodic polling loop. Idempotent: calling twice is a no-op. */
  start(intervalMs: number = DEFAULT_INTERVAL_MS): void {
    if (this.running) return;
    this.intervalMs = intervalMs;
    this.running = true;
    logger.info(`OTS poller starting; interval=${this.intervalMs}ms; calendars=${KNOWN_CALENDARS.length}`, 'Ordpool');
    // First poll immediately so we don't wait an interval on cold start.
    this.tick().catch(e => logger.err('OTS poll tick failed: ' + (e instanceof Error ? e.message : e), 'Ordpool'));
    this.timer = setInterval(() => {
      this.tick().catch(e => logger.err('OTS poll tick failed: ' + (e instanceof Error ? e.message : e), 'Ordpool'));
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.running = false;
  }

  /** One poll across every calendar. Returns per-calendar stats. */
  async tick(): Promise<PollResult[]> {
    if (this.inFlight) return [];
    this.inFlight = true;
    try {
      const out: PollResult[] = [];
      for (const cal of KNOWN_CALENDARS) {
        out.push(await this.pollOne(cal));
      }
      // One unreachable calendar is routine: they are independent operators
      // and the set is redundant on purpose, so the others still hydrate the
      // txid set. Losing every calendar in the same tick is ours to care
      // about — no calendar means no new OTS commits observed at all.
      if (out.length > 0 && out.every(r => !r.ok)) {
        logger.warn(`OTS poll: no calendar responded (${out.length} tried)`, 'Ordpool');
      }
      return out;
    } finally {
      this.inFlight = false;
    }
  }

  private async pollOne(cal: OtsCalendar): Promise<PollResult> {
    let body: CalendarResponse;
    try {
      body = await this.fetchCalendarJson(cal.url);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      logger.debug(`OTS poll ${cal.nickname}: unreachable -- ${message}`, 'Ordpool');
      return { calendar: cal.nickname, ok: false, errorMessage: message, newConfirmed: 0, newPending: 0, upgraded: 0, totalSeen: 0 };
    }

    // The calendar's tip is the canonical 32-byte merkle root we'll attach to
    // every newly-seen tx in this poll cycle. Pre-existing rows already have a
    // merkle_root from when they were first inserted.
    const tipHex = body.tip && body.tip !== 'None' ? body.tip : null;

    let newConfirmed = 0;
    let newPending = 0;
    let upgraded = 0;
    const txList = Array.isArray(body.transactions) ? body.transactions : [];

    // Confirmed-only batch (server filters confirmations > 0).
    for (const tx of txList) {
      if (!tx.txid) continue;
      const inSet = ordpoolOtsTxidSet.has(tx.txid);

      if (!inSet) {
        // Newly-seen tx that's already confirmed at the calendar.
        if (tx.blockheight !== undefined && tx.blockhash !== undefined && tx.blocktime !== undefined) {
          // Read the tx's OWN committed root from its OP_RETURN; the calendar
          // tip is only the LATEST root, so it is a best-effort fallback used
          // only when the electrs fetch fails.
          const merkleRoot = await this.resolveMerkleRoot(tx.txid, tipHex ?? tx.txid);
          await ordpoolOtsRepository.upsertConfirmed({
            txid: tx.txid,
            calendar: cal.nickname,
            merkleRoot,
            blockhash: tx.blockhash,
            blockheight: tx.blockheight,
            blocktime: tx.blocktime,
            fee: Math.abs(typeof tx.fee === 'number' ? tx.fee : 0),  // normalise calendar-served negative fees
            feerate: typeof tx.feerate === 'string' ? tx.feerate : (tx.feerate !== undefined ? String(tx.feerate) : '0'),
          });
          ordpoolOtsTxidSet.add(tx.txid);
          newConfirmed++;
        }
      } else {
        // Already in our set. If the row is still pending in the DB but the
        // calendar now reports confirmation data, upgrade it.
        if (tx.blockheight !== undefined && tx.blockhash !== undefined && tx.blocktime !== undefined) {
          const existing = await ordpoolOtsRepository.getByTxid(tx.txid);
          if (existing && !existing.confirmedAt) {
            await ordpoolOtsRepository.upsertConfirmed({
              txid: tx.txid,
              calendar: cal.nickname,
              merkleRoot: existing.merkleRoot,
              blockhash: tx.blockhash,
              blockheight: tx.blockheight,
              blocktime: tx.blocktime,
              fee: Math.abs(typeof tx.fee === 'number' ? tx.fee : 0),
              feerate: typeof tx.feerate === 'string' ? tx.feerate : (tx.feerate !== undefined ? String(tx.feerate) : '0'),
            });
            upgraded++;
          }
        }
      }
    }

    // Mempool: the server only surfaces the LATEST unconfirmed via most_recent_tx
    // (older RBF-replaced versions count via prior_versions, no txids exposed),
    // so a version is caught only if a poll lands while it is current. See
    // DEFAULT_INTERVAL_MS for why that is an accepted loss.
    const mr = body.most_recent_tx;
    if (mr && mr !== 'None' && !ordpoolOtsTxidSet.has(mr)) {
      const merkleRoot = await this.resolveMerkleRoot(mr, tipHex ?? mr);
      await ordpoolOtsRepository.upsertPending({ txid: mr, calendar: cal.nickname, merkleRoot });
      ordpoolOtsTxidSet.add(mr);
      newPending++;
    }

    return { calendar: cal.nickname, ok: true, newConfirmed, newPending, upgraded, totalSeen: txList.length };
  }

  private async fetchCalendarJson(url: string): Promise<CalendarResponse> {
    const res = await fetchWithTimeout(url, {
      headers: {
        // Identify ourselves on every poll so calendar operators recognise
        // the traffic and have a path to contact us instead of rate-limiting
        // an anonymous Node fetch UA.
        'Accept': 'application/json',
        'User-Agent': OTS_OUTBOUND_USER_AGENT,
      },
    }, FETCH_TIMEOUT_MS, this.fetchImpl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json() as CalendarResponse;
  }

  /**
   * The 32-byte Merkle root a calendar tx commits lives in its OWN OP_RETURN
   * (vout[1]), not in the calendar's current `tip` -- the tip is only the
   * latest root, so stamping every newly-seen tx with it is wrong for any tx
   * that is not the newest. Fetch the tx from electrs and read its real root,
   * matching the backfill (extractMerkleRoot). On a fetch / shape failure fall
   * back to `fallback` so the tx is still recorded this cycle.
   */
  private async resolveMerkleRoot(txid: string, fallback: string): Promise<string> {
    try {
      const base = config.ESPLORA.REST_API_URL.replace(/\/$/, '');
      const res = await fetchWithTimeout(`${base}/tx/${txid}`, {
        headers: { 'Accept': 'application/json' },
      }, FETCH_TIMEOUT_MS, this.fetchImpl);
      if (!res.ok) return fallback;
      const tx = await res.json() as ElectrsTxLite;
      return looksLikeCalendarCommit(tx) ? extractMerkleRoot(tx) : fallback;
    } catch {
      return fallback;
    }
  }
}

export default new OrdpoolOtsPoller();
