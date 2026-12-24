import logger from '../logger';
import ordpoolOtsRepository from '../repositories/OrdpoolOtsRepository';
import ordpoolOtsTxidSet from './ordpool-ots-txid-set';
import { OTS_OUTBOUND_USER_AGENT } from './ordpool-ots-user-agent';
import { getOtsCalendars, OtsCalendar as ConfiguredCalendar } from './explorer/_ordpool/ots-calendars-config';
import { FetchLimits, fetchWithTimeout } from './ordpool-fetch';
import { esploraFetch } from './_ordpool/esplora-fetch';
import config from '../config';
import { commitFee, extractMerkleRoot, looksLikeCalendarCommit, ElectrsTxLite } from './ordpool-ots-backfill';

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
 * `otsserver/rpc.py:247-277` (1e955ea3) for the source-of-truth shape.
 */
export interface CalendarTransaction {
  txid: string;
  // Not read, all of them: block, fee and fee rate come from the transaction.
  blockhash?: string;
  blockheight?: number;
  blocktime?: number;
  confirmations: number;
  fee: number;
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

/** A calendar's JSON lists its commits of the last weeks and two QR codes; the longest is a few hundred kilobytes. */
const CALENDAR_LIMITS: FetchLimits = { timeoutMs: 12 * 1000, maxBytes: 4 * 1024 * 1024 };
/** One transaction from our own Esplora server. */
const TX_LIMITS: FetchLimits = { timeoutMs: 12 * 1000, maxBytes: 4 * 1024 * 1024 };

/**
 * Transactions looked up per calendar and tick. A calendar commits a handful
 * per hour, so more than that are left over only after a long pause, and the
 * next ticks take them.
 */
const LOOKUPS_PER_CALENDAR = 500;

const TXID = /^[0-9a-f]{64}$/;

/**
 * Rows the fee repair rereads per tick. Each costs one electrs lookup over the
 * local socket; once no row is left at fee 0 the pass is a single empty query.
 */
const FEE_REPAIR_BATCH = 50;

/**
 * The check of the stored blocks runs on every sixth tick, once an hour, and
 * rereads this many rows. Only a reorganisation leaves any.
 */
const CHAIN_CHECK_EVERY = 6;
const CHAIN_CHECK_BATCH = 50;

interface OtsBlock { blockhash: string; blockheight: number; blocktime: number }

/** Whether the answer says which block the transaction is in, or that it is in none. */
function saysItsBlock(tx: ElectrsTxLite): boolean {
  return tx.status?.confirmed === false || blockOf(tx) !== null;
}

function blockOf(tx: ElectrsTxLite): OtsBlock | null {
  const { confirmed, block_hash: blockhash, block_height: blockheight, block_time: blocktime } = tx.status ?? {};
  return confirmed && blockhash && blockheight !== undefined && blocktime !== undefined ? { blockhash, blockheight, blocktime } : null;
}

class OrdpoolOtsPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private intervalMs = DEFAULT_INTERVAL_MS;
  private inFlight = false;          // de-overlap if a poll runs long
  // Calendar requests go out over the network, electrs requests over its
  // unix socket when one is configured (`esplora-fetch.ts`).
  private fetchImpl: typeof fetch = (...args) => esploraFetch(...args);
  /** Where the fee repair continues; null starts again at the oldest row. */
  private repairCursor: { blockheight: number; txid: string } | null = null;
  /** Ticks since the start, and where the check of the stored blocks continues. */
  private ticks = 0;
  private chainCursor = '';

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
      await this.repairZeroFees();
      if (this.ticks++ % CHAIN_CHECK_EVERY === 0) {
        await this.repairBlocks();
      }
      return out;
    } finally {
      this.inFlight = false;
    }
  }

  private async pollOne(cal: OtsCalendar): Promise<PollResult> {
    const result: PollResult = { calendar: cal.nickname, ok: true, newConfirmed: 0, newPending: 0, upgraded: 0, totalSeen: 0 };
    let body: CalendarResponse;
    try {
      body = await this.fetchCalendarJson(cal.url);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      logger.debug(`OTS poll ${cal.nickname}: no usable answer -- ${message}`, 'Ordpool');
      return { ...result, ok: false, errorMessage: message };
    }

    // The calendar names its txs; everything recorded about one (its block,
    // Merkle root, fee and fee rate) is read from the tx itself via electrs. A
    // tx electrs cannot give us is skipped and retried on the next poll, so no
    // row is written with a stand-in value (mapping OTSAPI-05, OTSAPI-06).
    // One entry that fails leaves the others alone.
    const txids = (body.transactions ?? []).map((tx) => tx?.txid).filter((txid) => typeof txid === 'string' && TXID.test(txid));
    result.totalSeen = txids.length;
    let lookups = 0;
    for (const txid of txids) {
      if (lookups === LOOKUPS_PER_CALENDAR) {
        break;
      }
      try {
        const inSet = ordpoolOtsTxidSet.has(txid);
        const existing = inSet ? await ordpoolOtsRepository.getByTxid(txid) : null;
        // Already in our set and confirmed: nothing to do.
        if (inSet && (!existing || existing.confirmedAt)) continue;

        lookups++;
        const commit = await this.fetchCommit(txid);
        if (!commit?.block) continue;
        await ordpoolOtsRepository.upsertConfirmed({
          txid,
          calendar: cal.nickname,
          merkleRoot: commit.merkleRoot,
          ...commit.block,
          fee: commit.fee,
          feerate: commit.feerate,
        });
        if (inSet) {
          result.upgraded++;
        } else {
          ordpoolOtsTxidSet.add(txid);
          result.newConfirmed++;
        }
      } catch (e) {
        logger.warn(`OTS poll ${cal.nickname}: ${txid} not recorded: ${e instanceof Error ? e.message : e}`, 'Ordpool');
      }
    }

    // Mempool: the server only surfaces the LATEST unconfirmed via most_recent_tx
    // (older RBF-replaced versions count via prior_versions, no txids exposed),
    // so a version is caught only if a poll lands while it is current. See
    // DEFAULT_INTERVAL_MS for why that is an accepted loss.
    const mr = body.most_recent_tx;
    if (typeof mr === 'string' && TXID.test(mr) && !ordpoolOtsTxidSet.has(mr)) {
      try {
        const commit = await this.fetchCommit(mr);
        if (commit) {
          await ordpoolOtsRepository.upsertPending({ txid: mr, calendar: cal.nickname, merkleRoot: commit.merkleRoot });
          ordpoolOtsTxidSet.add(mr);
          result.newPending++;
        }
      } catch (e) {
        logger.warn(`OTS poll ${cal.nickname}: ${mr} not recorded: ${e instanceof Error ? e.message : e}`, 'Ordpool');
      }
    }

    return result;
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
    }, CALENDAR_LIMITS, this.fetchImpl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json() as CalendarResponse | null;
    if (typeof body !== 'object' || body === null || Array.isArray(body) || !(body.transactions === undefined || Array.isArray(body.transactions))) {
      throw new Error('not the JSON of a calendar');
    }
    return body;
  }

  /**
   * Repair pass for rows stored with fee 0, which the poller once copied from
   * a calendar's JSON (catallaxy reports 0 for txs that paid; mapping
   * OTSAPI-06). Each is reread from its transaction via electrs; a row electrs
   * cannot give is left at 0, never given a stand-in value. The pass walks on
   * from where the last tick stopped, so rows it cannot repair never block the
   * others; after the newest row it starts again at the oldest, which retries
   * the skipped ones. Runs on every tick and is a single empty query once
   * nothing is left. A failure is logged, it never stops the poll.
   */
  async repairZeroFees(limit: number = FEE_REPAIR_BATCH): Promise<{ repaired: number; skipped: number }> {
    const result = { repaired: 0, skipped: 0 };
    let firstSkipped: string | null = null;
    try {
      const rows = await ordpoolOtsRepository.getConfirmedZeroFeeRows(limit, this.repairCursor ?? undefined);
      for (const row of rows) {
        const commit = await this.fetchCommit(row.txid);
        if (commit && await ordpoolOtsRepository.repairFee(row.txid, commit.fee, commit.feerate)) {
          result.repaired++;
        } else {
          result.skipped++;
          firstSkipped ??= row.txid;
        }
      }
      this.repairCursor = rows.length === limit ? rows[rows.length - 1] : null;
      if (result.repaired || result.skipped) {
        // the first skipped txid makes a row electrs cannot give visible
        logger.info(`OTS fee repair: repaired ${result.repaired}, skipped ${result.skipped}`
          + (firstSkipped ? ` (first skipped ${firstSkipped})` : ''), 'Ordpool');
      }
    } catch (e) {
      logger.warn('OTS fee repair failed: ' + (e instanceof Error ? e.message : e), 'Ordpool');
    }
    return result;
  }

  /**
   * Rereads the rows whose block is not in our chain, as after a
   * reorganisation: the transaction is in another block by then, or in none. A
   * row stays as it is while electrs does not answer, or names the same block.
   * A transaction electrs does not know counts as unconfirmed only if we know
   * the row's block as stale. The check walks on like the fee repair.
   */
  async repairBlocks(limit: number = CHAIN_CHECK_BATCH): Promise<{ moved: number; unconfirmed: number }> {
    const result = { moved: 0, unconfirmed: 0 };
    try {
      const rows = await ordpoolOtsRepository.getConfirmedOutsideChain(limit, this.chainCursor);
      for (const row of rows) {
        const tx = await this.fetchTx(row.txid);
        if (tx === null || (tx === 'unknown' && !row.stale)) {
          continue;
        }
        const block = tx === 'unknown' ? null : blockOf(tx);
        if (block?.blockhash !== row.blockhash && await ordpoolOtsRepository.moveToBlock(row.txid, row.blockhash, block)) {
          result[block ? 'moved' : 'unconfirmed']++;
        }
      }
      this.chainCursor = rows.length === limit ? rows[rows.length - 1].txid : '';
      if (rows.length) {
        logger.info(`OTS block check: ${rows.length} rows outside the chain, ${result.moved} moved to another block, ${result.unconfirmed} unconfirmed`, 'Ordpool');
      }
    } catch (e) {
      logger.warn('OTS block check failed: ' + (e instanceof Error ? e.message : e), 'Ordpool');
    }
    return result;
  }

  /**
   * A calendar tx as electrs has it: its Merkle root (its OWN OP_RETURN, not
   * the calendar's current `tip`, which is only the latest root), the fee it
   * paid and the block it is in, null while it is in none. `null` when electrs
   * does not answer, the tx is not a calendar commit, or electrs gives no fee;
   * the caller then retries next poll.
   */
  private async fetchCommit(txid: string): Promise<{ merkleRoot: string; fee: number; feerate: string; block: OtsBlock | null } | null> {
    const tx = await this.fetchTx(txid);
    if (tx === null || tx === 'unknown' || !looksLikeCalendarCommit(tx)) return null;
    const paid = commitFee(tx);
    if (!paid) return null;
    return { merkleRoot: extractMerkleRoot(tx), ...paid, block: blockOf(tx) };
  }

  /** A transaction from electrs, 'unknown' when it has none of that id, `null` when it gives no usable answer. */
  private async fetchTx(txid: string): Promise<ElectrsTxLite | 'unknown' | null> {
    try {
      const base = config.ESPLORA.REST_API_URL.replace(/\/$/, '');
      const res = await fetchWithTimeout(`${base}/tx/${txid}`, {
        headers: { 'Accept': 'application/json' },
      }, TX_LIMITS, this.fetchImpl);
      if (res.status === 404) return 'unknown';
      if (!res.ok) return null;
      const tx = await res.json() as ElectrsTxLite | null;
      return tx?.txid === txid && saysItsBlock(tx) ? tx : null;
    } catch {
      return null;
    }
  }
}

export default new OrdpoolOtsPoller();
