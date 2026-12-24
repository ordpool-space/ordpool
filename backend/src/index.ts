import express from 'express';
import { Application, Request, Response, NextFunction } from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as WebSocket from 'ws';
import bitcoinApi from './api/bitcoin/bitcoin-api-factory';
import cluster from 'cluster';
import DB from './database';
import config from './config';
import blocks from './api/blocks';
import memPool from './api/mempool';
import diskCache from './api/disk-cache';
import statistics from './api/statistics/statistics';
import websocketHandler from './api/websocket-handler';
import logger from './logger';
import backendInfo from './api/backend-info';
import loadingIndicators from './api/loading-indicators';
import mempool from './api/mempool';
import elementsParser from './api/liquid/elements-parser';
import databaseMigration from './api/database-migration';
import { createElectrsProxyMiddleware } from './electrs-proxy-middleware';
import { esploraReadiness } from './api/_ordpool/rbitcoin-readiness';
import { mainLoopRetry } from './api/_ordpool/main-loop-retry'; // HACK -- Ordpool
import { ordpoolCachePolicy } from './ordpool-cache-policy-middleware';
import { ordpoolCors } from './ordpool-cors-middleware';
import { createRecursionProxyMiddleware } from './recursion-proxy-middleware';
import { createInscriptionAssetsProxyMiddleware } from './inscription-assets-proxy-middleware';
import syncAssets from './sync-assets';
import icons from './api/liquid/icons';
import { Common } from './api/common';
import poolsUpdater from './tasks/pools-updater';
import indexer from './indexer';
import nodesRoutes from './api/explorer/nodes.routes';
import channelsRoutes from './api/explorer/channels.routes';
import generalLightningRoutes from './api/explorer/general.routes';
import lightningStatsUpdater from './tasks/lightning/stats-updater.service';
import networkSyncService from './tasks/lightning/network-sync.service';
import statisticsRoutes from './api/statistics/statistics.routes';
import pricesRoutes from './api/prices/prices.routes';
import miningRoutes from './api/mining/mining-routes';
import liquidRoutes from './api/liquid/liquid.routes';
import bitcoinRoutes from './api/bitcoin/bitcoin.routes';
import servicesRoutes from './api/services/services-routes';
import fundingTxFetcher from './tasks/lightning/sync-tasks/funding-tx-fetcher';
import forensicsService from './tasks/lightning/forensics.service';
import priceUpdater from './tasks/price-updater';
import chainTips from './api/chain-tips';
import { AxiosError } from 'axios';
import v8 from 'v8';
import { formatBytes, getBytesUnit } from './utils/format';
import { apiErrorHandler } from './utils/api';
import redisCache from './api/redis-cache';
import accelerationApi from './api/services/acceleration';
import bitcoinCoreRoutes from './api/bitcoin/bitcoin-core.routes';
import bitcoinSecondClient from './api/bitcoin/bitcoin-second-client';
import aboutRoutes from './api/about.routes';
import mempoolBlocks from './api/mempool-blocks';
import walletApi from './api/services/wallets';
import stratumApi from './api/services/stratum';

// HACK -- Ordpool imports
import ordpoolDatabaseMigration from './api/ordpool-database-migration';
import ordpoolOtsTxidSet from './api/ordpool-ots-txid-set';
import ordpoolOtsPoller from './api/ordpool-ots-poller';
import ordpoolStatsDaily from './api/explorer/_ordpool/ordpool-stats-daily';
import ordpoolStatisticsSnapshots from './api/explorer/_ordpool/ordpool-statistics-snapshots';
import loopStallMonitor from './api/_ordpool/loop-stall-monitor'; // HACK -- Ordpool: event-loop stall journal
import generalOrdpoolRoutes from './api/explorer/_ordpool/ordpool.routes';
import { checkHiddenList, loadHiddenList } from './api/explorer/_ordpool/hidden-content';
import ordpoolIndexer from './ordpool-indexer';

class Server {
  private wss: WebSocket.Server | undefined;
  private wssUnixSocket: WebSocket.Server | undefined;
  private server: http.Server | undefined;
  private serverUnixSocket: http.Server | undefined;
  private app: Application;
  private currentBackendRetryInterval = 1;
  private backendRetryCount = 0;

  private maxHeapSize: number = 0;
  private heapLogInterval: number = 60;
  private warnedHeapCritical: boolean = false;
  private lastHeapLogTime: number | null = null;

  constructor() {
    this.app = express();
    this.app.set('case sensitive routing', true);

    if (cluster.isPrimary && config.MEMPOOL.UNIX_SOCKET_PATH) {
      this.clearStaleUnixSocket(config.MEMPOOL.UNIX_SOCKET_PATH);
    }

    if (!config.MEMPOOL.SPAWN_CLUSTER_PROCS) {
      void this.startServer();
      return;
    }

    if (cluster.isPrimary) {
      logger.notice(`Mempool Server (Master) is running on port ${config.MEMPOOL.HTTP_PORT} (${backendInfo.getShortCommitHash()})`);

      const numCPUs = config.MEMPOOL.SPAWN_CLUSTER_PROCS;
      for (let i = 0; i < numCPUs; i++) {
        const env = { workerId: i };
        const worker = cluster.fork(env);
        worker.process['env'] = env;
      }

      cluster.on('exit', (worker, code, signal) => {
        const workerId = worker.process['env'].workerId;
        logger.warn(`Mempool Worker PID #${worker.process.pid} workerId: ${workerId} died. Restarting in 10 seconds... ${signal || code}`);
        setTimeout(() => {
          const env = { workerId: workerId };
          const newWorker = cluster.fork(env);
          newWorker.process['env'] = env;
        }, 10000);
      });
    } else {
      void this.startServer(true);
    }
  }

  /** @asyncSafe */
  async startServer(worker = false): Promise<void> {
    logger.notice(`Starting Mempool Server${worker ? ' (worker)' : ''}... (${backendInfo.getShortCommitHash()})`);

    // HACK --- Ordpool: read the hidden list, and report configured entries that hide nothing
    loadHiddenList();
    checkHiddenList();

    // Register cleanup listeners for exit events
    ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGUSR1', 'SIGUSR2'].forEach(event => {
      process.on(event, () => { this.forceExit(event); });
    });
    process.on('exit', () => {
      logger.debug(`'exit' event triggered`);
      this.exitCleanup();
    });
    process.on('uncaughtException', (error) => {
      console.error(`uncaughtException:`, error);
      this.forceExit('uncaughtException', 1);
    });
    process.on('unhandledRejection', (reason, promise) => {
      console.error(`unhandledRejection:`, reason, promise);
      this.forceExit('unhandledRejection', 1);
    });

    if (config.MEMPOOL.BACKEND === 'esplora') {
      bitcoinApi.startHealthChecks();
    }
    // HACK -- Ordpool: poll rbitcoin's /readyz when it is the Esplora upstream (rbitcoin-readiness.ts)
    esploraReadiness()?.start();

    if (config.DATABASE.ENABLED) {
      DB.getPidLock();

      await DB.checkDbConnection();
      try {
        if (process.env.npm_config_reindex_blocks === 'true') { // Re-index requests
          await databaseMigration.$blocksReindexingTruncate();
        }
        await databaseMigration.$initializeOrMigrateDatabase();

        // HACK -- Ordpool database migration
        await ordpoolDatabaseMigration.$initializeOrMigrateDatabase();

        // HACK -- Ordpool: bootstrap the in-memory OTS txid set from the
        // ordpool_stats_ots satellite table, then start the poller so new
        // calendar commits land continuously. Per-tx OTS labelling
        // (`getOtsFlag` in `Common.getTransactionFlags`) reads this set.
        //
        // Bootstrap is fail-soft: a satellite-table outage at boot must
        // NOT abort backend startup. Worst case the set stays empty,
        // `getOtsFlag` returns 0n for every tx, no OTS badges appear --
        // and the poller's regular cycle (or a manual `bootstrap()`
        // retry from elsewhere) catches up once the DB is healthy. The
        // alternative -- coupling a non-critical feature to backend
        // liveness -- would be worse.
        try {
          await ordpoolOtsTxidSet.bootstrap();
        } catch (e) {
          logger.warn('OTS txid-set bootstrap failed; continuing with empty set. Reason: ' + (e instanceof Error ? e.message : e), 'Ordpool');
        }
        ordpoolOtsPoller.start();
        // Backfills the ordpool-stats daily rollup on first tick (if empty) and
        // keeps today's bucket current; the stats API reads it for day/week/
        // month/year charts.
        ordpoolStatsDaily.start();
        // HACK -- Ordpool: the statistics route answers from precomputed
        // charts (ordpool-statistics-snapshots.ts): rollup charts after each
        // rollup refresh, live charts on each new block and every minute.
        ordpoolStatsDaily.onRefreshed(() => { ordpoolStatisticsSnapshots.refreshLogged('rollup'); });
        blocks.setNewBlockCallback(() => { ordpoolStatisticsSnapshots.refreshLogged('live'); });
        ordpoolStatisticsSnapshots.start();
        // HACK -- Ordpool: journal every event-loop stall of 50ms or more with the jobs that were running.
        loopStallMonitor.start();
      } catch (e) {
        throw new Error(e instanceof Error ? e.message : 'Error');
      }
    }

    this.app
      /* HACK -- Ordpool: CORS is an allowlist, see ordpool-cors-middleware.ts.
      .use((req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Accept,Authorization,Cache-Control,Content-Type,DNT,If-Modified-Since,Keep-Alive,Origin,User-Agent,X-Requested-With');
        res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count,X-Mempool-Auth');
        next();
      })
      */
      // HACK --- Ordpool: CORS allowlist, applied at flush time so no proxied
      // upstream header overrides it (see ordpool-cors-middleware.ts).
      .use(ordpoolCors)
      // HACK --- Ordpool: edge/browser cache-policy (see ordpool-cache-policy-middleware.ts).
      .use(ordpoolCachePolicy)
      // HACK --- Ordpool: cheap nginx replacement (see electrs-proxy-middleware.ts).
      .use('/api', createElectrsProxyMiddleware(config.ESPLORA?.REST_API_URL))
      // HACK --- Ordpool: serve inscription-preview helper assets through the
      // backend so that iframes hosted at api.ordpool.space can resolve them.
      .use('/resources/inscription-assets', createInscriptionAssetsProxyMiddleware())
      // HACK --- Ordpool: the recursion endpoints, answered from our ord
      // instance without a redirect (see recursion-proxy-middleware.ts).
      .use(createRecursionProxyMiddleware())
      .use(express.urlencoded({ extended: true, limit: '10mb' }))
      .use(express.text({ type: ['text/plain', 'application/base64'], limit: '10mb' }))
      .use(express.json({ limit: '10mb' }))
      ;

    if (config.DATABASE.ENABLED && config.FIAT_PRICE.ENABLED) {
      /** @asyncUnsafe */
      await priceUpdater.$initializeLatestPriceWithDb();
    }

    this.server = http.createServer(this.app);
    this.wss = new WebSocket.Server({ server: this.server, maxPayload: websocketHandler.MAX_MESSAGE_SIZE });
    if (config.MEMPOOL.UNIX_SOCKET_PATH) {
      this.serverUnixSocket = http.createServer(this.app);
      this.wssUnixSocket = new WebSocket.Server({ server: this.serverUnixSocket, maxPayload: websocketHandler.MAX_MESSAGE_SIZE });
    }

    this.setUpWebsocketHandling();

    // HACK -- Ordpool: live pools-v2.json fetch retired in favour of the
    // bundled file at backend/src/tasks/_ordpool/pools-v2.json. The file
    // is refreshed nightly by .github/workflows/refresh-pools-v2.yml
    // (commits with [skip ci] so no 3am deploy). New pool definitions
    // ride into prod with the next regular deployment.
    await poolsUpdater.loadBundledPools();
    /* HACK -- Ordpool: original upstream block retained for merge symmetry.
    await poolsUpdater.updatePoolsJson(); // Needs to be done before loading the disk cache because we sometimes wipe it
    if (config.DATABASE.ENABLED === true && config.MEMPOOL.ENABLED && ['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) && !poolsUpdater.currentSha) {
      logger.err(`Failed to retrieve pools-v2.json sha, cannot run block indexing. Please make sure you've set valid urls in your mempool-config.json::MEMPOOL::POOLS_JSON_URL and mempool-config.json::MEMPOOL::POOLS_JSON_TREE_UR, aborting now`);
      return process.exit(1);
    }
    */

    await syncAssets.syncAssets$();
    if (config.DATABASE.ENABLED) {
      /** @asyncUnsafe */
      await mempoolBlocks.updatePools$();
    }
    if (config.MEMPOOL.ENABLED) {
      if (config.MEMPOOL.CACHE_ENABLED) {
        await diskCache.$loadMempoolCache();
      } else if (config.REDIS.ENABLED) {
        let currentMempoolTxids: Set<string> | undefined;
        try {
          currentMempoolTxids = new Set(await bitcoinApi.$getRawMempool());
        } catch (e) {
          logger.warn(`Failed to fetch raw mempool before loading Redis cache. Reason: ${e instanceof Error ? e.message : e}`);
        }
        /** @asyncUnsafe */
        await redisCache.$loadCache(currentMempoolTxids);
      }
    }

    if (config.STATISTICS.ENABLED && config.DATABASE.ENABLED && cluster.isPrimary) {
      statistics.startStatistics();
    }

    if (Common.isLiquid()) {
      const refreshIcons = () => {
        try {
          icons.loadIcons();
        } catch (e) {
          logger.err('Cannot load liquid icons. Ignoring. Reason: ' + (e instanceof Error ? e.message : e));
        }
      };
      // Run once on startup.
      refreshIcons();
      // Matches crontab refresh interval for asset db.
      setInterval(refreshIcons, 3600_000);
    }

    if (config.FIAT_PRICE.ENABLED) {
      void priceUpdater.$run();
    }
    await chainTips.updateOrphanedBlocks();

    this.setUpHttpApiRoutes();

    if (config.MEMPOOL.ENABLED) {
      void this.runMainUpdateLoop();
      indexer.scheduleSingleTask('poolsStats', 0);
    }

    setInterval(() => { this.healthCheck(); }, 2500);

    if (config.LIGHTNING.ENABLED) {
      void this.$runLightningBackend();
    }

    this.server.listen(config.MEMPOOL.HTTP_PORT, () => {
      if (worker) {
        logger.info(`Mempool Server worker #${process.pid} started`);
      } else {
        logger.notice(`Mempool Server is running on port ${config.MEMPOOL.HTTP_PORT}`);
      }
    });
    this.server.keepAliveTimeout = 70 * 1000;
    this.server.headersTimeout = 71 * 1000;

    if (this.serverUnixSocket) {
      this.serverUnixSocket.listen(config.MEMPOOL.UNIX_SOCKET_PATH, () => {
        if (worker) {
          logger.info(`Mempool Server worker #${process.pid} started`);
        } else {
          logger.notice(`Mempool Server is listening on ${config.MEMPOOL.UNIX_SOCKET_PATH}`);
        }
      });

      this.serverUnixSocket.keepAliveTimeout = 70 * 1000;
      this.serverUnixSocket.headersTimeout = 71 * 1000;
    }

    /* HACK -- Ordpool: pools-updater $startService loop retired; bundled
     * file is the only source (see backend/src/tasks/_ordpool/pools-v2.json
     * and the comment above where loadBundledPools() is called).
     *
     * void poolsUpdater.$startService();
     */
  }

  clearStaleUnixSocket(path: string): void {
    try {
      if (fs.existsSync(path)) {
        fs.unlinkSync(path);
        logger.notice(`Removed stale unix socket ${path}`);
      }
    } catch (e) {
      logger.err(`Failed to remove stale unix socket ${path}. Reason: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** @asyncSafe */
  async runMainUpdateLoop(): Promise<void> {
    const start = Date.now();
    try {
      try {
        await memPool.$updateMemPoolInfo();
      } catch (e) {
        const msg = `updateMempoolInfo: ${(e instanceof Error ? e.message : e)}`;
        if (config.MEMPOOL.USE_SECOND_NODE_FOR_MINFEE) {
          logger.warn(msg);
        } else {
          logger.debug(msg);
        }
      }
      // HACK -- Ordpool: named spans for the stall journal (loop-stall-monitor.ts); upstream: await bitcoinApi.$getRawMempool();
      const newMempool = await loopStallMonitor.span('bitcoinApi.$getRawMempool', () => bitcoinApi.$getRawMempool());
      const minFeeMempool = memPool.limitGBT ? await bitcoinSecondClient.getRawMemPool() : null;
      const minFeeTip = memPool.limitGBT ? await bitcoinSecondClient.getBlockCount() : -1;
      const latestAccelerations = await accelerationApi.$updateAccelerations();
      // HACK -- Ordpool: named span; upstream: await blocks.$updateBlocks();
      const numHandledBlocks = await loopStallMonitor.span('blocks.$updateBlocks', () => blocks.$updateBlocks());
      await poolsUpdater.$recheckBlocks();
      const pollRate = config.MEMPOOL.POLL_RATE_MS * (indexer.indexerIsRunning() ? 10 : 1);
      if (numHandledBlocks === 0) {
        // HACK -- Ordpool: named span; upstream: await memPool.$updateMempool(...) with the same arguments
        await loopStallMonitor.span('memPool.$updateMempool', () => memPool.$updateMempool(newMempool, latestAccelerations, minFeeMempool, minFeeTip, pollRate));
      }
      void indexer.$run();

      // HACK -- Ordpool indexer (backfills ordpool stats for historical blocks)
      await loopStallMonitor.span('ordpoolIndexer.run', () => ordpoolIndexer.run());

      if (config.WALLETS.ENABLED) {
        // might take a while, so run in the background
        void walletApi.$syncWallets();
      }
      if (config.FIAT_PRICE.ENABLED) {
        void priceUpdater.$run();
      }

      // rerun immediately if we skipped the mempool update, otherwise wait POLL_RATE_MS
      const elapsed = Date.now() - start;
      const remainingTime = Math.max(0, pollRate - elapsed);
      setTimeout(this.runMainUpdateLoop.bind(this), numHandledBlocks > 0 ? 0 : remainingTime);
      this.backendRetryCount = 0;
    } catch (e: any) {
      this.backendRetryCount++;
      /* HACK -- Ordpool: the retry is decided in mainLoopRetry (main-loop-retry.ts), which keeps this behaviour for real errors and logs nothing while the rbitcoin readiness gate is closed
      let loggerMsg = `Exception in runMainUpdateLoop() (count: ${this.backendRetryCount}). Retrying in ${this.currentBackendRetryInterval} sec.`;
      loggerMsg += ` Reason: ${(e instanceof Error ? e.message : e)}.`;
      if (e?.stack) {
        loggerMsg += ` Stack trace: ${e.stack}`;
      }
      // When we get a first Exception, only `logger.debug` it and retry after 5 seconds
      // From the second Exception, `logger.warn` the Exception and increase the retry delay
      if (this.backendRetryCount >= 5) {
        logger.warn(loggerMsg);
        mempool.setOutOfSync();
      } else {
        logger.debug(loggerMsg);
      }
      */
      const retry = mainLoopRetry(e, this.backendRetryCount, this.currentBackendRetryInterval);
      if (retry.level === 'warn' && retry.message) {
        logger.warn(retry.message);
      } else if (retry.level === 'debug' && retry.message) {
        logger.debug(retry.message);
      }
      if (retry.outOfSync) {
        mempool.setOutOfSync();
      }
      if (e instanceof AxiosError) {
        logger.debug(`AxiosError: ${e?.message}`);
      }
      /* HACK -- Ordpool: the delay comes from mainLoopRetry
      setTimeout(this.runMainUpdateLoop.bind(this), 1000 * this.currentBackendRetryInterval);
      */
      setTimeout(this.runMainUpdateLoop.bind(this), retry.delayMs);
    } finally {
      diskCache.unlock();
    }
  }

  /** @asyncSafe */
  async $runLightningBackend(): Promise<void> {
    try {
      await fundingTxFetcher.$init();
      await networkSyncService.$startService();
      await lightningStatsUpdater.$startService();
      await forensicsService.$startService();
    } catch(e) {
      logger.err(`Exception in $runLightningBackend. Restarting in 1 minute. Reason: ${(e instanceof Error ? e.message : e)}`);
      await Common.sleep$(1000 * 60);
      void this.$runLightningBackend();
    };
  }

  setUpWebsocketHandling(): void {
    if (this.wss) {
      websocketHandler.addWebsocketServer(this.wss);
    }
    if (this.wssUnixSocket) {
      websocketHandler.addWebsocketServer(this.wssUnixSocket);
    }

    if (Common.isLiquid() && config.DATABASE.ENABLED) {
      /** @asyncSafe */
      const parseElements = async (): Promise<void> => {
        try {
          await elementsParser.$parse();
        } catch (e) {
          logger.warn('Elements parsing error: ' + (e instanceof Error ? e.message : e));
        }
      };
      blocks.setNewBlockCallback(parseElements);
      void parseElements();
      setInterval(() => { void parseElements(); }, 60_000);
    }
    websocketHandler.setupConnectionHandling();
    // HACK -- Ordpool: register the WS broadcaster that pushes
    // `otsCommitFlipped` to clients tracking a txid the moment the OTS
    // poller learns about its calendar batch. See
    // ORDPOOL-FLAGS-ARCHITECTURE.md §4 and §7 item 1.
    websocketHandler.setupOtsCommitFlipBroadcasts();
    if (config.MEMPOOL.ENABLED) {
      statistics.setNewStatisticsEntryCallback(websocketHandler.handleNewStatistic.bind(websocketHandler));
      memPool.setAsyncMempoolChangedCallback(websocketHandler.$handleMempoolChange.bind(websocketHandler));
    }
    if (config.FIAT_PRICE.ENABLED) {
      priceUpdater.setRatesChangedCallback(websocketHandler.handleNewConversionRates.bind(websocketHandler));
    }
    loadingIndicators.setProgressChangedCallback(websocketHandler.handleLoadingChanged.bind(websocketHandler));

    void accelerationApi.connectWebsocket();
    if (config.STRATUM.ENABLED) {
      void stratumApi.connectWebsocket();
    }
  }

  setUpHttpApiRoutes(): void {
    bitcoinRoutes.initRoutes(this.app);
    if (config.MEMPOOL.OFFICIAL) {
      bitcoinCoreRoutes.initRoutes(this.app);
    }
    pricesRoutes.initRoutes(this.app);
    // HACK -- Ordpool: register statistics read-routes even when the sampler
    // is off (STATISTICS.ENABLED=false). Upstream's dashboard polls
    // /api/v1/statistics/2h unconditionally; without these routes, every
    // page load on prod emits a 404 to the browser console. The handler
    // just SELECTs from an empty `statistics` table and returns []. We
    // still gate on DATABASE.ENABLED + MEMPOOL.ENABLED so the routes only
    // come up when their backing storage exists.
    if (config.DATABASE.ENABLED && config.MEMPOOL.ENABLED) {
      statisticsRoutes.initRoutes(this.app);
    }
    if (Common.indexingEnabled() && config.MEMPOOL.ENABLED) {
      miningRoutes.initRoutes(this.app);
    }
    if (Common.isLiquid()) {
      liquidRoutes.initRoutes(this.app);
    }
    if (config.LIGHTNING.ENABLED) {
      generalLightningRoutes.initRoutes(this.app);
      nodesRoutes.initRoutes(this.app);
      channelsRoutes.initRoutes(this.app);
    }
    if (config.WALLETS.ENABLED) {
      servicesRoutes.initRoutes(this.app);
    }
    if (!config.MEMPOOL.OFFICIAL) {
      aboutRoutes.initRoutes(this.app);
    }

    // HACK -- Ordpool API routes
    generalOrdpoolRoutes.initRoutes(this.app);
    this.app.use(apiErrorHandler);
  }

  healthCheck(): void {
    const now = Date.now();
    const stats = v8.getHeapStatistics();
    this.maxHeapSize = Math.max(stats.used_heap_size, this.maxHeapSize);
    const warnThreshold = 0.8 * stats.heap_size_limit;

    const byteUnits = getBytesUnit(Math.max(this.maxHeapSize, stats.heap_size_limit));

    if (!this.warnedHeapCritical && this.maxHeapSize > warnThreshold) {
      this.warnedHeapCritical = true;
      logger.warn(`Used ${(this.maxHeapSize / stats.heap_size_limit * 100).toFixed(2)}% of heap limit (${formatBytes(this.maxHeapSize, byteUnits, true)} / ${formatBytes(stats.heap_size_limit, byteUnits)})!`);
    }
    if (this.lastHeapLogTime === null || (now - this.lastHeapLogTime) > (this.heapLogInterval * 1000)) {
      logger.debug(`Memory usage: ${formatBytes(this.maxHeapSize, byteUnits)} / ${formatBytes(stats.heap_size_limit, byteUnits)}`);
      this.warnedHeapCritical = false;
      this.maxHeapSize = 0;
      this.lastHeapLogTime = now;
      this.server?.getConnections((error, count) => {
        if (!error) {
          logger.debug(`${count} open TCP sockets`);
        }
      });
      this.serverUnixSocket?.getConnections((error, count) => {
        if (!error) {
          logger.debug(`${count} open unix sockets`);
        }
      });
    }
  }

  forceExit(exitEvent, code?: number): void {
    logger.debug(`triggering exit for signal: ${exitEvent}`);
    if (code != null) {
      // override the default exit code
      process.exitCode = code;
    }
    process.exit();
  }

  exitCleanup(): void {
    if (config.DATABASE.ENABLED) {
      DB.releasePidLock();
    }
    this.server?.close();
    this.serverUnixSocket?.close();
    this.wss?.close();
    if (this.wssUnixSocket) {
      this.wssUnixSocket.close();
    }
  }
}

((): Server => new Server())();
