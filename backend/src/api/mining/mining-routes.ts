import { Application, Request, Response } from 'express';
import config from '../../config';
import logger from '../../logger';
import BlocksAuditsRepository from '../../repositories/BlocksAuditsRepository';
import BlocksRepository from '../../repositories/BlocksRepository';
import DifficultyAdjustmentsRepository from '../../repositories/DifficultyAdjustmentsRepository';
import HashratesRepository from '../../repositories/HashratesRepository';
import bitcoinClient from '../bitcoin/bitcoin-client';
import mining from './mining';
import PricesRepository from '../../repositories/PricesRepository';
import AccelerationRepository from '../../repositories/AccelerationRepository';
import accelerationApi from '../services/acceleration';
import { handleError } from '../../utils/api';
import { SingleFlightCache } from '../_ordpool/single-flight-cache';
import { clientKey } from '../_ordpool/esplora-proxy-limits';
import { cachedFeesSpan, cachedMiningAggregate, FEES_SPAN_RETRY_AFTER_S, MAX_REWARD_STATS_BLOCKS, MiningAggregateBusyError, miningIntervalGuard, parseFeesTimespan, parseRewardStatsBlockCount } from '../_ordpool/mining-aggregates';

// HACK -- Ordpool: cache the all-time block count used for the /mining/pools
// X-total-count header. It is interval-independent and changes only ~once per
// block (~10 min), but BlocksRepository.$blockCount(null, null) runs
// `count(height) WHERE stale = 0` over ~654k rows (~11s -- a bare COUNT(*) is
// instant, the stale filter forces a full scan). Uncached it ran on EVERY
// /mining/pools request and was the residual latency left after the pools-stats
// cache (prod incident 2026-09-07). Short-TTL cache + single-flight, mirroring
// mining.$getPoolsStats. Module-scope because the route handlers are registered
// unbound (they use no `this`).
export const TOTAL_BLOCK_COUNT_TTL_MS = 5 * 60 * 1000;
const totalBlockCountCache = new SingleFlightCache<number>(TOTAL_BLOCK_COUNT_TTL_MS, 'total block count');

/** Reset the cached total block count (test hook). */
export function __resetTotalBlockCountCache(): void {
  totalBlockCountCache.clear();
}

/**
 * All-time block count (stale excluded) for the X-total-count header, served
 * from a short-TTL cache with single-flight so concurrent /mining/pools requests
 * share ONE underlying count instead of each running the ~11s scan.
 */
export function getCachedTotalBlockCount(): Promise<number> {
  return totalBlockCountCache.get('all', () => BlocksRepository.$blockCount(null, null));
}

const HEIGHT_REGEX = /^\d{1,10}$/;
const TXID_REGEX = /^[a-f0-9]{64}$/i;
const POOL_SLUG_REGEX = /^[a-z0-9-]+$/;

class MiningRoutes {
  public initRoutes(app: Application) {
    // HACK -- Ordpool: an interval outside the ones the charts send is 400
    // before any route below runs (api/_ordpool/mining-aggregates.ts).
    // `mining/hashrate/pools` without an interval matches
    // `mining/hashrate/:interval` with interval "pools" and is refused too.
    app.get([
      'mining/pools/:interval', 'mining/hashrate/pools/:interval', 'mining/hashrate/:interval',
      'mining/blocks/fees/:interval', 'mining/blocks/rewards/:interval', 'mining/blocks/fee-rates/:interval',
      'mining/blocks/fee-rates/:interval/precise',
      'mining/blocks/sizes-weights/:interval', 'mining/blocks/predictions/:interval', 'mining/difficulty-adjustments/:interval',
    ].map((p) => config.MEMPOOL.API_URL_PREFIX + p), miningIntervalGuard);
    app
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pools', this.$listPools)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pools/:interval', this.$getPools)
      // HACK -- Ordpool: the per-pool detail endpoints are switched off and
      // answer 410 Gone ($poolDetailDisabled); the frontend pool page
      // redirects to the block list (graphs.routing.module). The pools-LIST
      // routes (`mining/pools`, `mining/pools/:interval`) stay on.
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/hashrate', this.$poolDetailDisabled)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/blocks', this.$poolDetailDisabled)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/blocks/:height', this.$poolDetailDisabled)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug', this.$poolDetailDisabled)
      /* HACK -- Ordpool: original mempool registrations, preserved for merge clarity.
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/hashrate', this.$getPoolHistoricalHashrate)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/blocks', this.$getPoolBlocks)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug/blocks/:height', this.$getPoolBlocks)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/pool/:slug', this.$getPool)
      */
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/hashrate/pools/:interval', this.$getPoolsHistoricalHashrate)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/hashrate/:interval', this.$getHistoricalHashrate)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/difficulty-adjustments', this.$getDifficultyAdjustments)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/reward-stats/:blockCount', this.$getRewardStats)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/fees/:interval', this.$getHistoricalBlockFees)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/fees', this.$getBlockFeesTimespan)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/rewards/:interval', this.$getHistoricalBlockRewards)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/fee-rates/:interval', this.$getHistoricalBlockFeeRates)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/fee-rates/:interval/precise', this.$getHistoricalBlockFeeRatesPrecise)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/sizes-weights/:interval', this.$getHistoricalBlockSizeAndWeight)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/difficulty-adjustments/:interval', this.$getDifficultyAdjustments)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/predictions/:interval', this.$getHistoricalBlocksHealth)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/audit/scores', this.$getBlockAuditScores)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/audit/scores/:height', this.$getBlockAuditScores)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/audit/score/:hash', this.$getBlockAuditScore)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/audit/:hash', this.$getBlockAudit)
      .get(config.MEMPOOL.API_URL_PREFIX + 'mining/blocks/timestamp/:timestamp', this.$getHeightFromTimestamp)
      .get(config.MEMPOOL.API_URL_PREFIX + 'historical-price', this.$getHistoricalPrice)

      .get(config.MEMPOOL.API_URL_PREFIX + 'accelerations/pool/:slug', this.$getAccelerationsByPool)
      .get(config.MEMPOOL.API_URL_PREFIX + 'accelerations/block/:height', this.$getAccelerationsByHeight)
      .get(config.MEMPOOL.API_URL_PREFIX + 'accelerations/recent/:interval', this.$getRecentAccelerations)
      .get(config.MEMPOOL.API_URL_PREFIX + 'accelerations/total', this.$getAccelerationTotals)
      .get(config.MEMPOOL.API_URL_PREFIX + 'accelerations', this.$getActiveAccelerations)
      .post(config.MEMPOOL.API_URL_PREFIX + 'acceleration/request/:txid', this.$requestAcceleration)
    ;
  }

  // HACK -- Ordpool: answers the switched-off pool detail endpoints with
  // 410 Gone and a one-day cache, so a client reads "not offered" rather
  // than an empty pool. No frontend page of ours calls them.
  private $poolDetailDisabled(req: Request, res: Response): void {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.status(410).type('text/plain').send('Pool details are not available on this server.');
  }

  private async $getHistoricalPrice(req: Request, res: Response): Promise<void> {
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      if (['testnet', 'signet', 'liquidtestnet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Prices are not available on testnets.');
        return;
      }
      const timestamp = parseInt(req.query.timestamp as string, 10) || 0;
      const currency = req.query.currency as string;

      let response;
      if (timestamp && currency) {
        response = await PricesRepository.$getNearestHistoricalPrice(timestamp, currency);
      } else if (timestamp) {
        response = await PricesRepository.$getNearestHistoricalPrice(timestamp);
      } else if (currency) {
        response = await PricesRepository.$getHistoricalPrices(currency);
      } else {
        response = await PricesRepository.$getHistoricalPrices();
      }
      res.status(200).send(response);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical prices');
    }
  }

  private async $getPool(req: Request, res: Response): Promise<void> {
    try {
      const stats = await mining.$getPoolStat(req.params.slug);
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(stats);
    } catch (e) {
      if (e instanceof Error && e.message.indexOf('This mining pool does not exist') > -1) {
        handleError(req, res, 404, e.message);
      } else {
        handleError(req, res, 500, 'Failed to get pool');
      }
    }
  }

  private async $getPoolBlocks(req: Request, res: Response) {
    if (req.params.height !== undefined && !HEIGHT_REGEX.test(req.params.height)) {
      handleError(req, res, 400, 'Invalid block height');
      return;
    }
    try {
      const poolBlocks = await BlocksRepository.$getBlocksByPool(
        req.params.slug,
        req.params.height === undefined ? undefined : parseInt(req.params.height, 10),
      );
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(poolBlocks);
    } catch (e) {
      if (e instanceof Error && e.message.indexOf('This mining pool does not exist') > -1) {
        handleError(req, res, 404, e.message);
      } else {
        handleError(req, res, 500, 'Failed to get blocks for pool');
      }
    }
  }

  private async $listPools(req: Request, res: Response): Promise<void> {
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());

      const pools = await mining.$listPools();
      if (!pools) {
        res.status(500).end();
        return;
      }

      res.header('X-total-count', pools.length.toString());
      if (pools.length === 0) {
        res.status(204).send();
      } else {
        res.json(pools);
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get pools');
    }
  }

  private async $getPools(req: Request, res: Response) {
    try {
      const stats = await mining.$getPoolsStats(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(stats);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get pools');
    }
  }

  private async $getPoolsHistoricalHashrate(req: Request, res: Response) {
    try {
      const hashrates = await mining.$getPoolsHistoricalHashrate(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      res.json(hashrates);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get pools historical hashrate');
    }
  }

  private async $getPoolHistoricalHashrate(req: Request, res: Response) {
    try {
      const hashrates = await HashratesRepository.$getPoolWeeklyHashrate(req.params.slug);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      res.json(hashrates);
    } catch (e) {
      if (e instanceof Error && e.message.indexOf('This mining pool does not exist') > -1) {
        handleError(req, res, 404, e.message);
      } else {
        handleError(req, res, 500, 'Failed to get pool historical hashrate');
      }
    }
  }

  private async $getHistoricalHashrate(req: Request, res: Response) {
    let currentHashrate = 0, currentDifficulty = 0;
    try {
      currentHashrate = await bitcoinClient.getNetworkHashPs(1008);
      currentDifficulty = await bitcoinClient.getDifficulty();
    } catch (e) {
      logger.debug('Bitcoin Core is not available, using zeroed value for current hashrate and difficulty');
    }

    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const hashrates = await cachedMiningAggregate(`network-hashrate|${req.params.interval}`, () => HashratesRepository.$getNetworkDailyHashrate(req.params.interval));
      // const hashrates = await HashratesRepository.$getNetworkDailyHashrate(req.params.interval);
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const difficulty = await cachedMiningAggregate(`hashrate-difficulty|${req.params.interval}`, () => DifficultyAdjustmentsRepository.$getAdjustments(req.params.interval, false));
      // const difficulty = await DifficultyAdjustmentsRepository.$getAdjustments(req.params.interval, false);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      res.json({
        hashrates: hashrates,
        difficulty: difficulty,
        currentHashrate: currentHashrate,
        currentDifficulty: currentDifficulty,
      });
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical hashrate');
    }
  }

  private async $getHistoricalBlockFees(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockFees = await cachedMiningAggregate(`fees|${req.params.interval}`, () => mining.$getHistoricalBlockFees(req.params.interval));
      // const blockFees = await mining.$getHistoricalBlockFees(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockFees);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical block fees');
    }
  }

  private async $getBlockFeesTimespan(req: Request, res: Response) {
    // HACK -- Ordpool: the window is checked, widened to whole steps and served
    // through a bounded cache of its own (api/_ordpool/mining-aggregates.ts);
    // a malformed window is 400. Upstream lines kept below.
    const span = parseFeesTimespan(req.query.from, req.query.to, Math.floor(Date.now() / 1000));
    if (!span) {
      res.status(400).type('text/plain').send('from and to must be unix seconds with from <= to, between the first block and now.');
      return;
    }
    try {
      /*
      const from = parseInt(req.query.from as string, 10);
      const to = parseInt(req.query.to as string, 10);
      if (isNaN(from) || isNaN(to)) {
        handleError(req, res, 400, `Parameters 'from' and 'to' must be integers`);
        return;
      }
      if (from > to) {
        handleError(req, res, 400, `Parameter 'from' must be lesser than parameter 'to'`);
        return;
      }
      const blockFees = await mining.$getBlockFeesTimespan(parseInt(req.query.from as string, 10), parseInt(req.query.to as string, 10));
      */
      const blockFees = await cachedFeesSpan(span, clientKey(req.headers['cf-connecting-ip'], req.socket.remoteAddress), () => mining.$getBlockFeesTimespan(span.from, span.to));
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockFees);
    } catch (e) {
      if (e instanceof MiningAggregateBusyError) {
        res.header('Cache-control', 'no-store');
        res.setHeader('Retry-After', String(FEES_SPAN_RETRY_AFTER_S));
        res.status(503).type('text/plain').send('busy, retry shortly');
        return;
      }
      handleError(req, res, 500, 'Failed to get historical block fees');
    }
  }

  private async $getHistoricalBlockRewards(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockRewards = await cachedMiningAggregate(`rewards|${req.params.interval}`, () => mining.$getHistoricalBlockRewards(req.params.interval));
      // const blockRewards = await mining.$getHistoricalBlockRewards(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockRewards);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical block rewards');
    }
  }

  private async $getHistoricalBlockFeeRates(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockFeeRates = await cachedMiningAggregate(`fee-rates|${req.params.interval}`, () => mining.$getHistoricalBlockFeeRates(req.params.interval));
      // const blockFeeRates = await mining.$getHistoricalBlockFeeRates(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockFeeRates);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical block fee rates');
    }
  }

  private async $getHistoricalBlockFeeRatesPrecise(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockFeeRates = await cachedMiningAggregate(`fee-rates-precise|${req.params.interval}`, () => mining.$getHistoricalBlockFeeRates(req.params.interval, true));
      // const blockFeeRates = await mining.$getHistoricalBlockFeeRates(req.params.interval, true);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockFeeRates);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get precise historical block fee rates');
    }
  }

  private async $getHistoricalBlockSizeAndWeight(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockSizesAndWeights = await cachedMiningAggregate(`sizes-weights|${req.params.interval}`, () => mining.$getHistoricalBlockSizesAndWeights(req.params.interval));
      // const blockSizesAndWeights = await mining.$getHistoricalBlockSizesAndWeights(req.params.interval);
      const blockCount = await getCachedTotalBlockCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blockSizesAndWeights);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical block size and weight');
    }
  }

  private async $getDifficultyAdjustments(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const difficulty = await cachedMiningAggregate(`difficulty-adjustments|${req.params.interval}`, () => DifficultyAdjustmentsRepository.$getRawAdjustments(req.params.interval, true));
      // const difficulty = await DifficultyAdjustmentsRepository.$getRawAdjustments(req.params.interval, true);
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      res.json(difficulty.map(adj => [adj.time, adj.height, adj.difficulty, adj.adjustment]));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical difficulty adjustments');
    }
  }

  private async $getRewardStats(req: Request, res: Response) {
    // HACK -- Ordpool: 1 to MAX_REWARD_STATS_BLOCKS, else 400, and through the
    // shared aggregation cache (api/_ordpool/mining-aggregates.ts).
    const blockCount = parseRewardStatsBlockCount(req.params.blockCount);
    if (blockCount === null) {
      res.status(400).type('text/plain').send(`blockCount must be an integer from 1 to ${MAX_REWARD_STATS_BLOCKS}.`);
      return;
    }
    try {
      /* HACK -- Ordpool: the count is checked above
      const REWARD_STATS_CAP = 52_560;
      if (!/^[1-9]\d*$/.test(req.params.blockCount)) {
        handleError(req, res, 400, `Parameter 'blockCount' must be a valid non-zero integer`);
        return;
      }
      const blockCount = parseInt(req.params.blockCount, 10);
      if (blockCount > REWARD_STATS_CAP) {
        handleError(req, res, 400, `Parameter 'blockCount' can be at most ${REWARD_STATS_CAP} / ~1 year`);
        return;
      }
      const response = await mining.$getRewardStats(blockCount);
      */
      const response = await cachedMiningAggregate(`reward-stats|${blockCount}`, () => mining.$getRewardStats(blockCount));
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(response);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get reward stats');
    }
  }

  private async $getHistoricalBlocksHealth(req: Request, res: Response) {
    try {
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blocksHealth = await cachedMiningAggregate(`blocks-health|${req.params.interval}`, () => mining.$getBlocksHealthHistory(req.params.interval));
      // const blocksHealth = await mining.$getBlocksHealthHistory(req.params.interval);
      // HACK -- Ordpool: shared aggregation cache (api/_ordpool/mining-aggregates.ts); upstream line kept below.
      const blockCount = await cachedMiningAggregate('blocks-health-count', () => BlocksAuditsRepository.$getBlocksHealthCount());
      // const blockCount = await BlocksAuditsRepository.$getBlocksHealthCount();
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.header('X-total-count', blockCount.toString());
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(blocksHealth.map(health => [health.time, health.height, health.match_rate]));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical blocks health');
    }
  }

  public async $getBlockAudit(req: Request, res: Response) {
    try {
      const audit = await BlocksAuditsRepository.$getBlockAudit(req.params.hash);

      if (!audit) {
        handleError(req, res, 204, `This block has not been audited.`);
        return;
      }

      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24).toUTCString());
      res.json(audit);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block audit');
    }
  }

  private async $getHeightFromTimestamp(req: Request, res: Response) {
    try {
      const timestamp = parseInt(req.params.timestamp, 10);
      // This will prevent people from entering milliseconds etc.
      // Block timestamps are allowed to be up to 2 hours off, so 24 hours
      // will never put the maximum value before the most recent block
      const nowPlus1day = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
      // Prevent non-integers that are not seconds
      if (!/^[1-9][0-9]*$/.test(req.params.timestamp) || timestamp > nowPlus1day) {
        handleError(req, res, 400, `Invalid timestamp, value must be Unix seconds`);
        return;
      }
      const result = await BlocksRepository.$getBlockHeightFromTimestamp(
        timestamp,
      );
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get height from timestamp');
    }
  }

  private async $getBlockAuditScores(req: Request, res: Response) {
    if (req.params.height !== undefined && !HEIGHT_REGEX.test(req.params.height)) {
      handleError(req, res, 400, 'Invalid block height');
      return;
    }
    try {
      let height = req.params.height === undefined ? undefined : parseInt(req.params.height, 10);
      if (height == null) {
        height = await BlocksRepository.$mostRecentBlockHeight();
      }
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(await BlocksAuditsRepository.$getBlockAuditScores(height, height - 15));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block audit scores');
    }
  }

  public async $getBlockAuditScore(req: Request, res: Response) {
    try {
      const audit = await BlocksAuditsRepository.$getBlockAuditScore(req.params.hash);

      if (!audit) {
        handleError(req, res, 204, `This block has not been audited.`);
        return;
      }

      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24).toUTCString());
      res.json(audit);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block audit score');
    }
  }

  private async $getAccelerationsByPool(req: Request, res: Response): Promise<void> {
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      if (!config.MEMPOOL_SERVICES.ACCELERATIONS || ['testnet', 'signet', 'liquidtestnet', 'liquid', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Acceleration data is not available.');
        return;
      }
      res.status(200).send(await AccelerationRepository.$getAccelerationInfo(req.params.slug));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get accelerations by pool');
    }
  }

  private async $getAccelerationsByHeight(req: Request, res: Response): Promise<void> {
    if (!HEIGHT_REGEX.test(req.params.height)) {
      handleError(req, res, 400, 'Invalid block height');
      return;
    }
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24).toUTCString());
      if (!config.MEMPOOL_SERVICES.ACCELERATIONS || ['testnet', 'signet', 'liquidtestnet', 'liquid', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Acceleration data is not available.');
        return;
      }
      const height = req.params.height === undefined ? undefined : parseInt(req.params.height, 10);
      res.status(200).send(await AccelerationRepository.$getAccelerationInfo(null, height));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get accelerations by height');
    }
  }

  private async $getRecentAccelerations(req: Request, res: Response): Promise<void> {
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      if (!config.MEMPOOL_SERVICES.ACCELERATIONS || ['testnet', 'signet', 'liquidtestnet', 'liquid', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Acceleration data is not available.');
        return;
      }
      res.status(200).send(await AccelerationRepository.$getAccelerationInfo(null, null, req.params.interval));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get recent accelerations');
    }
  }

  private async $getAccelerationTotals(req: Request, res: Response): Promise<void> {
    const { pool, interval } = req.query;
    if ((pool !== undefined && (typeof pool !== 'string' || !POOL_SLUG_REGEX.test(pool))) || (interval !== undefined && typeof interval !== 'string')) {
      handleError(req, res, 400, 'Invalid pool or interval');
      return;
    }
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      if (!config.MEMPOOL_SERVICES.ACCELERATIONS || ['testnet', 'signet', 'liquidtestnet', 'liquid', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Acceleration data is not available.');
        return;
      }
      res.status(200).send(await AccelerationRepository.$getAccelerationTotals(pool, interval));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get acceleration totals');
    }
  }

  private async $getActiveAccelerations(req: Request, res: Response): Promise<void> {
    try {
      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      if (!config.MEMPOOL_SERVICES.ACCELERATIONS || ['testnet', 'signet', 'liquidtestnet', 'liquid', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Acceleration data is not available.');
        return;
      }
      res.status(200).send(Object.values(accelerationApi.getAccelerations() || {}));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get active accelerations');
    }
  }

  private async $requestAcceleration(req: Request, res: Response): Promise<void> {
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Cache-control', 'private, no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('expires', -1);
    if (!TXID_REGEX.test(req.params.txid)) {
      handleError(req, res, 400, 'Invalid transaction ID');
      return;
    }
    try {
      accelerationApi.accelerationRequested(req.params.txid);
      res.status(200).send();
    } catch (e) {
      handleError(req, res, 500, 'Failed to request acceleration');
    }
  }
}

export default new MiningRoutes();
