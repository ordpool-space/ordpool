import express, { Application, Request, Response } from 'express';
import { getFirstInscriptionHeight, InscriptionPreviewService, isValidInscriptionId, isValidTxid, logTxSize, ParsedInscription, PreviewInstructions } from 'ordpool-parser';

import config from '../../../config';
import logger from '../../../logger';
import blocks from '../../blocks';
import bitcoinApi from '../../bitcoin/bitcoin-api-factory';
import OrdpoolMissingStats from '../../ordpool-missing-stats';
import alkanesMetadataService, { ALKANES_RETRY_AFTER_S, alkaneIdOf, AlkanesBusyError } from '../../ordpool-alkanes-metadata';
import { FetchLimits, fetchWithTimeout } from '../../ordpool-fetch';
import ordpoolBlocksRepository from '../../../repositories/OrdpoolBlocksRepository';
import ordpoolOtsRepository from '../../../repositories/OrdpoolOtsRepository';
import { OTS_OUTBOUND_USER_AGENT } from '../../ordpool-ots-user-agent';
import ordpoolSkippedBlocksRepository from '../../../repositories/OrdpoolSkippedBlocksRepository';
import { isHidden, isHiddenListKnown } from './hidden-content';
import ordpoolAtomicalsApi, { ServedAtomicalFile } from './ordpool-atomicals.api';
import {
  contentNotFoundMessage, contentTypeHeader, decideContentEncoding, notAcceptableMessage, requestAcceptEncoding,
} from './ordpool-content-encoding';
import ordpoolInscriptionsApi from './ordpool-inscriptions.api';
import ordpoolStampsApi, { ServedStamp } from './ordpool-stamps.api';
import { ChartType, isAggregation, isInterval } from './ordpool-statistics-interface';
import ordpoolStatisticsApi from './ordpool-statistics.api';
import { refuseServiceWorker, setContentPolicy } from '../../_ordpool/content-policy';
import { clientKey, EsploraBusyError, esploraClientContext, esploraVisitorSlot, sendBusy } from '../../_ordpool/esplora-proxy-limits';
import { PARSED_CONTENT_LIMITS, SETTLED_DEPTH } from '../../_ordpool/parsed-content';
import { isOwnSpelling } from '../../_ordpool/recursion-routes';
import { ServedInscription, Settled } from './served-inscription';
import ordpoolStatisticsSnapshots from './ordpool-statistics-snapshots';
import { getOtsCalendarHosts, getOtsCalendars } from './ots-calendars-config';

/**
 * Answers 500 without telling the client why: the cause (often a database
 * error naming tables or columns) goes to the log only.
 */
function sendInternalError(res: Response, handler: string, e: unknown): void {
  logger.err(`${handler} failed: ${e instanceof Error ? e.message : String(e)}`, 'Ordpool');
  res.status(500).send('Internal server error.');
}

/** If the indexer hasn't recorded a per-block success in this many minutes,
 *  /api/v1/health/indexer-progress returns 503 and the heartbeat script
 *  (deploy-happyserver/scripts/healthcheck-ping.sh) skips its OK ping,
 *  triggering a Healthchecks.io grace-expiry alert. */
const MAX_LAG_MINUTES = 30;

/** What the relay takes from a calendar: a proof is a few hundred bytes to a few kilobytes. */
const OTS_RELAY_LIMITS: FetchLimits = { timeoutMs: 10_000, maxBytes: 64 * 1024 };


/* jscpd:ignore-start -- the ordpool route handlers share an upstream-forwarding shape
   (map upstream 200/404/else onto a response with headers), but each endpoint sets its OWN
   Cache-Control TTL per the repo's cache-policy rules, so the shape is deliberately repeated
   rather than funnelled through one helper that would blur those per-endpoint TTLs. Marked. */
class GeneralOrdpoolRoutes {

  public initRoutes(app: Application): void {
    app
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/statistics/:type/:interval/:aggregation', this.$getOrdpoolStatistics)
      .get(config.MEMPOOL.API_URL_PREFIX + 'health/indexer-progress', this.$getIndexerProgress)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/calendars', this.$getOtsCalendars)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/recent', this.$getOtsRecent)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/tx/:txid', this.$getOtsTx)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/block/:height', this.$getOtsBlock)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/upgrade/:calendar/:hash', this.$proxyOtsUpgrade)
      // Route-local express.raw so we receive the digest as a Buffer (not
      // body-parser-mangled text). Its 256-byte cap (real OTS digests are 32
      // bytes) holds for application/octet-stream, which the frontend sends.
      // A JSON, urlencoded, text/plain or application/base64 body is parsed
      // first by the global parsers in index.ts (10 MB each); express.raw then
      // leaves it alone and $proxyOtsDigest refuses it with 400, because the
      // body is not a Buffer.
      .post(
        config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/digest/:calendar',
        express.raw({ type: '*/*', limit: 256 }),
        this.$proxyOtsDigest,
      )
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/ots/stamp-calendars', this.$getOtsStampCalendars)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/alkanes/:block/:tx', this.$getAlkaneMetadata)
      .get(config.MEMPOOL.API_URL_PREFIX + 'ordpool/bitmap/:height', esploraVisitorSlot('block'), this.$getBitmap)
      .get('/content/:inscriptionId', refuseServiceWorker, esploraClientContext, this.getInscriptionContent)
      .get('/preview/:inscriptionId', refuseServiceWorker, esploraClientContext, this.getInscriptionPreview)
      .get('/stamp-content/:txid', refuseServiceWorker, esploraClientContext, this.getStampContent)
      .get('/atomical-content/:txid', refuseServiceWorker, esploraClientContext, this.getAtomicalContent);
  }

  /** Per-calendar summary for the /ots/calendars dashboard. */
  // https://ordpool.space/api/v1/ordpool/ots/calendars
  async $getOtsCalendars(req: Request, res: Response): Promise<void> {
    try {
      const stats = await ordpoolOtsRepository.getCalendarStats();
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(stats);
    } catch (e) {
      sendInternalError(res, '$getOtsCalendars', e);
    }
  }

  /** Most-recent confirmed OTS commits across every calendar. */
  // https://ordpool.space/api/v1/ordpool/ots/recent?limit=50
  async $getOtsRecent(req: Request, res: Response): Promise<void> {
    try {
      const raw = req.query.limit;
      const limit = Math.min(Math.max(parseInt(typeof raw === 'string' ? raw : '50', 10) || 50, 1), 500);
      const rows = await ordpoolOtsRepository.getRecent(limit);
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json(rows);
    } catch (e) {
      sendInternalError(res, '$getOtsRecent', e);
    }
  }

  /**
   * Proxy GET /timestamp/<hash> on a public OTS calendar.
   *
   * Why we proxy: the public OTS calendars (alice/bob/finney/...) do not
   * send `Access-Control-Allow-Origin` on their /timestamp/<hash> responses,
   * so the browser cannot read the body when polling for an upgrade. Their
   * /digest POST endpoint DOES allow CORS (when triggered as a "simple"
   * request, see frontend ots-stamp-verify.component.ts), but /timestamp/
   * does not. Server-side proxying side-steps the entire issue.
   *
   * Hostname is whitelisted so we don't accidentally turn into an open
   * proxy. The hash is sanity-checked as a 64-char lower-case hex string.
   *
   * Cache hint: upstream sets max-age=60 for 404s. We mirror that on the
   * 404 path so a tab leaving a long-pending stamp doesn't hammer us.
   */
  // https://ordpool.space/api/v1/ordpool/ots/upgrade/alice.btc.calendar.opentimestamps.org/<hex>
  async $proxyOtsUpgrade(req: Request, res: Response): Promise<void> {
    const allowed = getOtsCalendarHosts();
    const calendar = String(req.params.calendar || '').toLowerCase();
    const hash = String(req.params.hash || '').toLowerCase();
    if (!allowed.has(calendar)) {
      res.status(400).send('unknown calendar');
      return;
    }
    // Lower-case hex, even length, max 256 hex chars (128 bytes is more than
    // generous for any realistic OTS commitment, which is typically 32-48
    // bytes after the calendar's per-batch suffix bytes).
    if (!/^[0-9a-f]+$/.test(hash) || hash.length % 2 !== 0 || hash.length > 256) {
      res.status(400).send('invalid hash');
      return;
    }
    try {
      const upstream = await fetchWithTimeout(`https://${calendar}/timestamp/${hash}`, {
        headers: { 'User-Agent': OTS_OUTBOUND_USER_AGENT },
      }, OTS_RELAY_LIMITS);
      // Always return HTTP 200 and distinguish via Content-Type:
      //   200 + application/vnd.opentimestamps.v1 + binary body  -> upgraded
      //   200 + application/json + {"status":"pending"}          -> not yet published
      //   200 + application/json + {"status":"not-found"}        -> the calendar does not hold it
      // This avoids Chrome auto-logging "Failed to load resource: 404"
      // every minute for every still-pending stamp -- the response IS
      // expected and successful from our perspective.
      // Upstream 5xx maps to our 502 so genuine errors are visible.
      if (upstream.status === 200) {
        const body = Buffer.from(await upstream.arrayBuffer());
        // The bytes are the calendar's, unread. The browser checks them and
        // asks again when they are no proof, so no cache may repeat them.
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/vnd.opentimestamps.v1');
        res.status(200).end(body);
      } else if (upstream.status === 404) {
        // The calendar answers 404 both for a commitment it holds as pending
        // (body: the pending reason) and for one it does not hold at all
        // (body: exactly "Not found"); opentimestamps-server 1e955ea3,
        // otsserver/rpc.py:158-190. Mapping OTSAPI-01 / X-14.
        const reason = (await upstream.text()).trim();
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.setHeader('Content-Type', 'application/json');
        res.status(200).end(reason === 'Not found' ? '{"status":"not-found"}' : '{"status":"pending"}');
      } else {
        res.setHeader('Cache-Control', 'no-store');
        res.status(502).send(`upstream returned ${upstream.status}`);
      }
    } catch {
      res.status(502).send('upstream error');
    }
  }

  /**
   * Proxy POST /digest on a public OTS calendar.
   *
   * Why we proxy: privacy. Without this, the browser submits the user's
   * file hash directly to alice/bob/finney/catallaxy and each calendar
   * operator learns the user's IP at submission time. Routing through
   * ordpool makes the calendar see our backend's IP instead -- combined
   * with the existing /upgrade proxy and the all-local verify flow,
   * calendar operators never observe the user at all.
   *
   * Hostname is whitelisted; body is capped at 256 bytes (real OTS
   * digests are 32) so this can't become a generic POST relay.
   * Responses are binary (the OpenTimestamps commitment subtree);
   * we forward bytes verbatim.
   */
  // POST https://ordpool.space/api/v1/ordpool/ots/digest/alice.btc.calendar.opentimestamps.org
  async $proxyOtsDigest(req: Request, res: Response): Promise<void> {
    const allowed = getOtsCalendarHosts();
    const calendar = String(req.params.calendar || '').toLowerCase();
    if (!allowed.has(calendar)) {
      res.status(400).send('unknown calendar');
      return;
    }
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > 256) {
      res.status(400).send('invalid digest body');
      return;
    }
    try {
      const upstream = await fetchWithTimeout(`https://${calendar}/digest`, {
        method: 'POST',
        // text/plain matches what the direct-from-browser request used
        // and keeps the upstream's "simple request" code path; no
        // calendar validates Content-Type, they read the body verbatim.
        headers: {
          'Content-Type': 'text/plain',
          'User-Agent': OTS_OUTBOUND_USER_AGENT,
        },
        body,
      }, OTS_RELAY_LIMITS);
      if (upstream.status === 200) {
        const out = Buffer.from(await upstream.arrayBuffer());
        // Pending OTS commitment subtree -- different every call, never cacheable.
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/vnd.opentimestamps.v1');
        res.status(200).end(out);
      } else {
        res.setHeader('Cache-Control', 'no-store');
        res.status(502).send(`upstream returned ${upstream.status}`);
      }
    } catch {
      res.status(502).send('upstream error');
    }
  }

  /**
   * Returns the URI list the frontend Stamp & Verify drop-zone fans out to.
   *
   * Source of truth: backend/src/api/explorer/_ordpool/ots-calendars.json.
   * Edit that file to add or remove a calendar; no code change needed.
   * Cached at the edge for an hour.
   */
  // https://ordpool.space/api/v1/ordpool/ots/stamp-calendars
  async $getOtsStampCalendars(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json({ calendars: getOtsCalendars() });
  }

  /** All OTS commits at a given block height. Empty array if none. */
  // https://ordpool.space/api/v1/ordpool/ots/block/948192
  async $getOtsBlock(req: Request, res: Response): Promise<void> {
    try {
      const heightRaw = req.params.height;
      const height = parseInt(heightRaw, 10);
      if (!Number.isFinite(height) || height < 0 || height > 10_000_000) {
        res.status(400).send('height must be a non-negative integer below 10,000,000');
        return;
      }
      const rows = await ordpoolOtsRepository.getByBlockheight(height);
      // Block-level data is immutable once confirmed, cache hard.
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(rows);
    } catch (e) {
      sendInternalError(res, '$getOtsBlock', e);
    }
  }

  /** Single tx lookup. Always 200 with `{ found, row? }` so non-OTS txs
   *  don't surface as 404s in the browser devtools. Callers wanting only
   *  the boolean derive it from `found`. */
  // https://ordpool.space/api/v1/ordpool/ots/tx/8d8ce7ac7b68335a040243f31e7e3a2ba8fb82166ca569e7c8b80361b90e8b9f
  async $getOtsTx(req: Request, res: Response): Promise<void> {
    try {
      const txid = req.params.txid;
      if (!txid || !/^[0-9a-f]{64}$/i.test(txid)) {
        res.status(400).send('txid must be a 64-char lower-case hex string');
        return;
      }
      const row = await ordpoolOtsRepository.getByTxid(txid.toLowerCase());
      if (!row) {
        // Negative answer can flip to positive once the poller learns
        // about a new calendar batch (monotonic in the false→true
        // direction). 60s matches the poller cycle; SWR gives Cloudflare
        // 5 more minutes to keep serving while it refetches in the
        // background, absorbing thundering-herd on hot pages.
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        res.json({ found: false });
        return;
      }
      if (row.confirmedAt) {
        // Confirmed OTS commit data is effectively stable: merkle root,
        // calendar, fee, blockhash, blockheight don't change in the
        // common case. Cache 1h fresh + 24h stale-while-revalidate at
        // the edge. NOT `immutable` -- a reorg can rewrite blockhash /
        // blockheight on a recently-confirmed row, and that would
        // poison `immutable` caches forever.
        res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
      } else {
        // Pending rows are about to flip when the tx confirms.
        res.setHeader('Cache-Control', 'no-store');
      }
      res.json({ found: true, row });
    } catch (e) {
      sendInternalError(res, '$getOtsTx', e);
    }
  }

  /**
   * Public health + progress endpoint. Returns 200 when the missing-stats
   * indexer is making progress (lag <= MAX_LAG_MINUTES), 503 when stale.
   * The body is non-sensitive operational data — safe for the heartbeat
   * script to poll locally, for users to view in the browser, and for the
   * frontend to surface as queue/ETA info on the block detail page and as
   * a lag/skip banner on the Ordpool Stats page.
   *
   * @returns JSON `{ ok, lastSuccessAt, lagMinutes, maxLagMinutes,
   *                  skippedCount, skippedHeights, frontierHeight, tipHeight,
   *                  firstStatsHeight, pendingCount, blocksPerMinute }`.
   */
  async $getIndexerProgress(req: Request, res: Response): Promise<void> {
    try {
      const firstStatsHeight = getFirstInscriptionHeight(config.MEMPOOL.NETWORK);

      const [skippedCount, skippedHeights, frontierHeight, pendingCount] = await Promise.all([
        ordpoolSkippedBlocksRepository.getSkippedCount(),
        ordpoolSkippedBlocksRepository.getSkippedHeights(),
        ordpoolBlocksRepository.getMaxStatsHeight(),
        ordpoolBlocksRepository.getPendingStatsCount(firstStatsHeight),
      ]);

      const lastSuccessAt = OrdpoolMissingStats.getLastSuccessAt();
      const lagMs = lastSuccessAt === null ? null : Date.now() - lastSuccessAt.getTime();
      const lagMinutes = lagMs === null ? null : Math.round(lagMs / 60000);
      // The indexer is healthy if either it has nothing left to do
      // (pendingCount is 0 — the missing-stats backfill drained), or it
      // recorded a per-block save within MAX_LAG_MINUTES. Without the
      // pendingCount short-circuit we'd start returning 503 ~30 min after
      // backfill completes: lastSuccessAt is set only by the missing-stats
      // batch save, the live-block ingest path doesn't touch it, so a
      // fully-caught-up indexer would look stalled.
      const caughtUp = pendingCount === 0;
      const fresh = caughtUp || (lagMs !== null && lagMs <= MAX_LAG_MINUTES * 60 * 1000);

      res.setHeader('Cache-Control', 'no-store');
      res.status(fresh ? 200 : 503).json({
        ok: fresh,
        lastSuccessAt: lastSuccessAt === null ? null : lastSuccessAt.toISOString(),
        lagMinutes,
        maxLagMinutes: MAX_LAG_MINUTES,
        skippedCount,
        skippedHeights,
        frontierHeight,
        tipHeight: blocks.getCurrentBlockHeight(),
        firstStatsHeight,
        pendingCount,
        blocksPerMinute: OrdpoolMissingStats.getBlocksPerMinute(),
      });
    } catch (e) {
      sendInternalError(res, '$getIndexerProgress', e);
    }
  }

  // '1h' | 2h | '24h | '3d' | '1w' | '1m' | '3m' | '6m' | '1y' | '2y' | '3y' | '4y'
  // 'block' | 'hour' | 'day'

  // HACK -- Ordpool Stats
  // https://ordpool.space/api/v1/ordpool/statistics/mints/24h/block
  // https://ordpool.space/api/v1/ordpool/statistics/mints/3d/block
  // https://ordpool.space/api/v1/ordpool/statistics/mints/1y/block
  //
  // https://ordpool.space/api/v1/ordpool/statistics/mints/24h/hour
  // https://ordpool.space/api/v1/ordpool/statistics/mints/3d/hour
  // https://ordpool.space/api/v1/ordpool/statistics/mints/1y/hour
  //
  // https://ordpool.space/api/v1/ordpool/statistics/mints/24h/day
  // https://ordpool.space/api/v1/ordpool/statistics/mints/3d/day
  // https://ordpool.space/api/v1/ordpool/statistics/mints/1y/day
  async $getOrdpoolStatistics(req: Request, res: Response): Promise<void> {
    if (!ordpoolStatisticsApi.isChartType(req.params.type)) {
      res.status(400).send('Unknown chart type.');
      return;
    }
    const { interval, aggregation } = req.params;
    if (!isInterval(interval)) {
      res.status(400).send('Unknown interval.');
      return;
    }
    if (!isAggregation(aggregation)) {
      res.status(400).send('Unknown aggregation.');
      return;
    }
    // The chart comes from memory (ordpool-statistics-snapshots.ts), never
    // from MariaDB. Cache-Control is set by the cache-policy middleware.
    const type: ChartType = req.params.type;
    const snapshot = ordpoolStatisticsSnapshots.get(type, interval, aggregation);
    if (!snapshot) {
      res.setHeader('Retry-After', '10');
      res.status(503).type('text/plain').send('Statistics are being prepared.');
      return;
    }
    res.setHeader('ETag', snapshot.etag);
    res.setHeader('Last-Modified', new Date(snapshot.asOf).toUTCString());
    res.setHeader('X-Ordpool-Stats-As-Of', new Date(snapshot.asOf).toISOString());
    // Express answers a matching If-None-Match with 304 and no body (req.fresh).
    res.type('application/json').send(snapshot.body);
  }

  // GET https://ordpool.space/api/v1/ordpool/alkanes/2/0  -> DIESEL
  async $getAlkaneMetadata(req: Request, res: Response): Promise<void> {
    const blockRaw = req.params.block;
    const txRaw = req.params.tx;
    const alkaneId = alkaneIdOf(blockRaw, txRaw);
    if (!alkaneId) {
      res.status(400).json({ error: 'Invalid alkane id; expected non-negative integers' });
      return;
    }
    try {
      const row = await alkanesMetadataService.$getAlkaneMetadata(alkaneId, clientKey(req.headers['cf-connecting-ip'], req.socket?.remoteAddress));
      if (!row) {
        res.status(404).json({ error: 'No metadata; alkanes RPC not configured or alkane id invalid' });
        return;
      }
      // totalSupply is mutable (grows on mint). Short TTL with SWR so the
      // browser shows something instantly while we refresh in the background.
      res.setHeader('Cache-Control', row.name
        ? 'public, max-age=300, stale-while-revalidate=86400'
        : 'public, max-age=300');
      res.json({
        alkaneId: row.alkaneId,
        block: blockRaw,
        tx: txRaw,
        name: row.name,
        symbol: row.symbol,
        totalSupply: row.totalSupply,
        fetchedAt: row.fetchedAt.toISOString(),
        lastError: row.lastError,
      });
    } catch (e) {
      if (e instanceof AlkanesBusyError) {
        res.setHeader('Cache-Control', 'no-store');
        sendBusy(res, ALKANES_RETRY_AFTER_S);
        return;
      }
      sendInternalError(res, '$getAlkaneMetadata', e);
    }
  }

  // Returns the per-tx square-size array for the Bitmap protocol's block
  // visualisation, e.g. GET /api/v1/ordpool/bitmap/840000.
  //   200 { height, hash, sizes }  the block exists and was read.
  //   200 null   the block has not been mined: a fact about the chain.
  //   400        the height is not a non-negative integer.
  //   503        we cannot answer right now: the chain tip is not known yet
  //              or the RPC call failed. A failure of our own is never
  //              reported as a fact about the block; the frontend retries a
  //              503 and then says it could not load. The failure is logged
  //              at warn level, once per request, with height and cause.
  // Tip known: `getCurrentBlockHeight()` starts at 0 before the first block
  // update, which is also the real tip of a chain at its genesis block
  // (fresh regtest). A tip of 0 counts as known only when the newest
  // processed block is block 0 as well.
  // Cache: long+immutable for blocks safely below the chain tip; short for
  // recent confirmations (reorg safety); no-store for everything else.
  async $getBitmap(req: Request, res: Response): Promise<void> {
    const heightRaw = req.params.height;
    if (!/^\d+$/.test(heightRaw)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(400).send('height must be a non-negative integer');
      return;
    }
    const height = Number(heightRaw);
    const tip = blocks.getCurrentBlockHeight();
    const processed = blocks.getBlocks();
    const newest = processed[processed.length - 1];
    const tipKnown = Number.isFinite(tip) && (tip > 0 || (tip === 0 && newest?.height === 0));
    if (!tipKnown) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).send('chain tip not known yet');
      return;
    }
    if (height > tip) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(null);
      return;
    }
    try {
      const hash = await bitcoinApi.$getBlockHash(height);
      const txs = await blocks.$getStrippedBlockTransactions(hash);
      const sizes = txs.map(t => logTxSize(t.value));
      const depth = tip - height;
      res.setHeader('Cache-Control', depth >= SETTLED_DEPTH
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=60');
      res.status(200).json({ height, hash, sizes });
    } catch (error) {
      logger.warn(`/bitmap/${height} unavailable: ${error instanceof Error ? error.message : String(error)}`, 'Ordpool');
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).send('block data unavailable');
    }
  }

  // Test cases
  // SVG with gzip: https://ordpool.space/content/4c83f2e1d12d6f71e9f69159aff48f7946ce04c5ffcc3a3feee4080bac343722i0
  // Delegate: https://ordpool.space/content/6b6f65ba4bc2cbb8cec1e1ca5e1d426e442a05729cdbac6009cca185f7d95babi0
  // Complex SVG with JavaScript (only works when rendered server-side): https://ordpool.space/content/77709919918d38c8a89761e3cd300d22ef312948044217327f54e62cc01b47a0i0
  private async getInscriptionContent(req: Request, res: Response): Promise<void> {
    refusedUntilServed(res);
    const inscriptionId = req.params.inscriptionId;

    if (!inscriptionId) {
      res.status(400).send('Inscription ID is required.');
      return;
    }

    // HACK -- Ordpool: hidden inscriptions are refused before decoding the witness.
    if (refusedAsHidden(res, inscriptionId)) { return; }

    // A malformed id is the caller's mistake: 400, and nothing in the error log.
    if (!isValidTxid(inscriptionId) && !isValidInscriptionId(inscriptionId)) {
      res.status(400).send('Invalid inscription ID.');
      return;
    }

    try {

      // A bare 64-hex txid (no `iN` suffix) means: return the first image-bearing
      // inscription in this tx. Used by the block-overview atlas, which doesn't know
      // which inscription index in a batch reveal carries the image.
      const inscription = isValidTxid(inscriptionId)
        ? await ordpoolInscriptionsApi.$getFirstImageInscription(inscriptionId)
        : await ordpoolInscriptionsApi.$getInscriptionOrDelegeate(inscriptionId);

      if (refusedAsHidden(res, inscriptionId)) { return; }
      if (!inscription) {
        res.status(404).send('Transaction or inscription not found.');
        return;
      }

      sendInscription(res, inscription, inscriptionId, requestAcceptEncoding(req.headers?.['accept-encoding']));

    } catch (error) {
      // Never leak the upstream error string to a public response body; log it
      // server-side. A not-found tx is already a 404 above ($fetchTxByTxid maps
      // esplora 404 / Core RPC -5 to undefined), so this branch is a genuine fault.
      if (error instanceof EsploraBusyError) {
        sendBusy(res);
        return;
      }
      logger.err('/content error: ' + (error instanceof Error ? error.message : error));
      res.status(500).send('Internal server error.');
    }
  }

  // Test cases
  // Direct Render (Iframe mode): https://ordpool.space/preview/751007cf3090703f241894af5c057fc8850d650a577a800447d4f21f5d2cecdei0
  // Audio: https://ordpool.space/preview/ad99172fce60028406f62725b91b5c508edd95bf21310de5afeb0966ddd89be3i0
  // Image: https://ordpool.space/preview/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0
  // Markdown: https://ordpool.space/preview/c133c03e2ed44bb8ada79b1640b6649129de75a8f31d8e6ad573ede442f91cdbi0
  // Model: https://ordpool.space/preview/25013a3ab212e0ca5b3ccbd858ff988f506b77080c51963c948c055028af2051i0
  // Pdf: https://ordpool.space/preview/85b10531435304cbe47d268106b58b57a4416c76573d4b50fa544432597ad670i0i0
  // Pure Text: https://ordpool.space/preview/430901147831e41111aced3895ee4b9742cf72ac3cffa132624bd38c551ef379i0
  // Text, but JSON: https://ordpool.space/preview/b84deb50dcee499351e62bbbdcc9b306f8ac36aefc3fc1f1c5ede2bfa7164501i0
  // Text, but CODE: https://ordpool.space/preview/6dc2c16a74dedcae46300b2058ebadc7ca78aea78236459662375c8d7d9804dbi0
  // Unknown: https://ordpool.space/preview/06158001c0be9d375c10a56266d8028b80ebe1ef5e2a9c9a4904dbe31b72e01ci0
  // Video: https://ordpool.space/preview/700f348e1acef6021cdee8bf09e4183d6a3f4d573b4dc5585defd54009a0148ci0
  private async getInscriptionPreview(req: Request, res: Response): Promise<void> {
    refusedUntilServed(res);
    const inscriptionId = req.params.inscriptionId;

    if (!inscriptionId) {
      res.status(400).send('Inscription ID is required.');
      return;
    }

    // HACK -- Ordpool: hidden inscriptions are refused before decoding the witness.
    if (refusedAsHidden(res, inscriptionId)) { return; }

    // A malformed id is the caller's mistake: 400, and nothing in the error log.
    if (!isValidInscriptionId(inscriptionId)) {
      res.status(400).send('Invalid inscription ID.');
      return;
    }

    try {

      const preview = await ordpoolInscriptionsApi.$getInscriptionOrDelegeate(inscriptionId, async (inscription) => {
        const instructions = await InscriptionPreviewService.getPreview(inscription as Partial<ParsedInscription> as ParsedInscription); // why: the parser types the whole artifact, the preview reads only what ServedInscription has
        return instructions.renderDirectly ? { inscription } : { instructions, settled: inscription.settled };
      });

      if (refusedAsHidden(res, inscriptionId)) { return; }
      if (!preview) {
        res.status(404).send('Transaction or inscription not found.');
        return;
      }

      if (preview.inscription) {
        sendInscription(res, preview.inscription, inscriptionId, requestAcceptEncoding(req.headers?.['accept-encoding']));
      } else {
        sendPreview(res, preview.instructions, preview);
      }

    } catch (error) {
      if (error instanceof EsploraBusyError) {
        sendBusy(res);
        return;
      }
      logger.err('/preview error: ' + (error instanceof Error ? error.message : error));
      res.status(500).send('Internal server error.');
    }
  }

  // Test cases (live URLs once shipped):
  //   PNG stamp: https://ordpool.space/stamp-content/516e62beeffb26fb37f8e95e809274e5bbde76eb75a28357f6bbcd4eedbfe8ca
  //   SVG stamp: https://ordpool.space/stamp-content/085e0ccbf674dfd5934eb635d392250afb4b6ce41ceb1347335f6f0e64c2f7d6
  //   HTML stamp: https://ordpool.space/stamp-content/3dfc964777a27da2b93eddbe5a5da06923a1e1c7a80a386e884187dfb88877ff
  private async getStampContent(req: Request, res: Response): Promise<void> {
    refusedUntilServed(res);
    const txid = req.params.txid;

    if (!txid || !isValidTxid(txid)) {
      res.status(400).send('Valid txid is required.');
      return;
    }

    // HACK -- Ordpool: hidden content is refused before parsing/serving, same as /content and /preview.
    if (refusedAsHidden(res, txid)) { return; }

    try {
      const stamp = await ordpoolStampsApi.$getStamp(txid);
      if (refusedAsHidden(res, txid)) { return; }
      if (!stamp) {
        res.status(404).send('Stamp not found in this transaction.');
        return;
      }
      sendStamp(res, stamp);
    } catch (error) {
      if (error instanceof EsploraBusyError) {
        sendBusy(res);
        return;
      }
      logger.err('/stamp-content error: ' + (error instanceof Error ? error.message : error));
      res.status(500).send('Internal server error.');
    }
  }

  // Test cases (live URLs once shipped):
  //   ATOM DFT (PNG): https://ordpool.space/atomical-content/1d2f39f54320631d0432fa495a45a4f298a2ca1b18adef8e4356e327d003a694
  // No image-bearing file in the atomical → 404, same as a stamp without image.
  private async getAtomicalContent(req: Request, res: Response): Promise<void> {
    refusedUntilServed(res);
    const txid = req.params.txid;

    if (!txid || !isValidTxid(txid)) {
      res.status(400).send('Valid txid is required.');
      return;
    }

    // HACK -- Ordpool: hidden content is refused before parsing/serving, same as /content and /preview.
    if (refusedAsHidden(res, txid)) { return; }

    try {
      const file = await ordpoolAtomicalsApi.$getFirstAtomicalImage(txid);
      if (refusedAsHidden(res, txid)) { return; }
      if (!file) {
        res.status(404).send('No image-bearing file in this atomical.');
        return;
      }
      sendAtomicalFile(res, file);
    } catch (error) {
      if (error instanceof EsploraBusyError) {
        sendBusy(res);
        return;
      }
      logger.err('/atomical-content error: ' + (error instanceof Error ? error.message : error));
      res.status(500).send('Internal server error.');
    }
  }
}


/* jscpd:ignore-end */

// HACK -- Ordpool: cache-control for a served inscription, preview, stamp or
// atomical file (200). Once every transaction it was read from is settled, the
// bytes of an id never change, so the Cloudflare edge keeps them a year
// (`s-maxage`); a hidden id is purged from the edge, and because a purge does
// not reach browsers, they revalidate after a day (`max-age`, no `immutable`).
// Until then a txid can still come with another witness, and an answer is kept
// as long as the backend itself keeps what it read (`parsed-content.ts`).
// `no-transform` keeps Cloudflare from decoding a brotli/gzip body for a client
// that sends `Accept-Encoding: identity`: a 790-byte encoded inscription
// expands to ~794 MB at the edge on every uncached hit otherwise. We never
// decode server-side either (`inscription.getDataRaw()`).
const UNSETTLED_S = PARSED_CONTENT_LIMITS.unsettledMs / 1000;
export const CONTENT_CACHE_CONTROL = {
  settled: 'public, max-age=86400, s-maxage=31536000, no-transform',
  unsettled: `public, max-age=${UNSETTLED_S}, s-maxage=${UNSETTLED_S}, no-transform`,
} as const;

function setContentCacheControl(res: Response, { settled }: Settled): void {
  // A response keeps its request; the original URL is the one the edge keeps the answer under.
  if (!isOwnSpelling(res.req.originalUrl)) { return; }
  res.setHeader('Cache-Control', settled ? CONTENT_CACHE_CONTROL.settled : CONTENT_CACHE_CONTROL.unsettled);
}

/**
 * Every answer on the four content paths is `no-store` until a sender sets
 * CONTENT_CACHE_CONTROL on a 200, so no 400, 404, 406, 451 or 500 is kept by
 * the edge or a browser: a not-yet-seen transaction may exist a block later,
 * and a 451 must end when the id is shown again.
 *
 * Until then it is also plain text, so a refusal that repeats something of the
 * request is never read as a page. The policy stays for the content as well.
 */
function refusedUntilServed(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/plain;charset=utf-8');
  setContentPolicy(res);
}

/**
 * HACK -- Ordpool: answers 451 for hidden content, and 503 while the list of
 * what is hidden is not known. Asked before anything is
 * read, and again right before the answer: the reading takes time and may have
 * been started by another request.
 */
function refusedAsHidden(res: Response, id: string): boolean {
  if (!isHiddenListKnown()) {
    res.status(503).send('Content is not available right now.');
    return true;
  }
  if (!isHidden(id)) { return false; }
  res.status(451).send('This content is unavailable.');
  return true;
}

/** The bytes as a Buffer over the same memory: many slow downloads of one kept content hold it once. */
function sameBytes(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
}

function sendInscription(res: Response, inscription: ServedInscription, requestedId: string, acceptEncoding: string | undefined): void {

  // HACK -- Ordpool: ord's encoding negotiation, 406 for an encoding the
  // request does not accept (ordpool-content-encoding.ts, mapping FLD-10).
  // ord decides this before it looks at the body.
  const encoding = decideContentEncoding(inscription.getContentEncoding(), acceptEncoding);
  if (encoding.kind === 'not-acceptable') {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(406).send(notAcceptableMessage(encoding.encoding, acceptEncoding));
    return;
  }

  // HACK -- Ordpool: ord answers 404 (no-store) when the envelope has no body
  // at all, whatever its content type, and serves an empty body with 200 when
  // the body is present but empty (r.rs:333-335; mapping FLD-02, FLD-26).
  if (!inscription.hasBody) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).send(contentNotFoundMessage(requestedId));
    return;
  }

  // HACK -- Ordpool: a missing or unusable content type falls back to
  // application/octet-stream, as in ord (r.rs:302-308). Real case:
  // 4b9a822a..7553i0 is 35 bytes without a content type that ord serves.
  res.setHeader('Content-Type', contentTypeHeader(inscription.contentType));

  if (encoding.kind === 'forward') {
    res.setHeader('Content-Encoding', encoding.encoding);
  }

  res.setHeader('Content-Length', inscription.contentSize);

  setContentCacheControl(res, inscription);

  // Send the raw data
  res.status(200).send(sameBytes(inscription.getDataRaw()));
}

function sendPreview(res: Response, previewInstructions: PreviewInstructions, origin: Settled): void {

  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.setHeader('Content-Length', previewInstructions.previewContent.length);

  // HACK -- Ordpool: the preview HTML is a fixed template around the
  // inscription, so it caches like the content;
  // no-transform also keeps Cloudflare from minifying it.
  setContentCacheControl(res, origin);

  // Send the preview HTML
  res.status(200).send(previewInstructions.previewContent);
}

function sendStamp(res: Response, stamp: ServedStamp): void {
  res.setHeader('Content-Type', stamp.contentType);
  const bytes = stamp.getDataRaw();
  res.setHeader('Content-Length', bytes.length);
  setContentCacheControl(res, stamp);
  res.status(200).send(sameBytes(bytes));
}

function sendAtomicalFile(res: Response, file: ServedAtomicalFile): void {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Length', file.data.length);
  setContentCacheControl(res, file);
  res.status(200).send(sameBytes(file.data));
}

export default new GeneralOrdpoolRoutes();
