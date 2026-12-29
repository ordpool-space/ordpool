import {
  convertVerboseBlockToSimplePlus,
  DigitalArtifactAnalyserService,
  getFirstInscriptionHeight,
  TransactionSimplePlus,
} from 'ordpool-parser';

import config from '../config';
import logger from '../logger';
import ordpoolBlocksRepository from '../repositories/OrdpoolBlocksRepository';
import ordpoolSkippedBlocksRepository from '../repositories/OrdpoolSkippedBlocksRepository';
import bitcoinApi from './bitcoin/bitcoin-api-factory';
import bitcoinCore from './bitcoin/bitcoin-client';


// HACK -- Ordpool: Hard timeout for reading a block.
// The timeouts of both clients only cover "no response at all", not a server
// that starts to answer and then trickles its data in slowly.
// This wraps any promise with a hard deadline.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timeout after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * Processes ordpool stats for entries in the `blocks` table
 * that do not have corresponding data in the `ordpool_stats` table.
 *
 * Reads the block from the esplora server, as the main loop does for every new
 * block, so all stats come from the same source. Bitcoin Core takes over for a
 * while after a failure.
 */
class OrdpoolMissingStats {
  /**
   * The timestamp until which blocks are read from Bitcoin Core.
   * If null, they come from the esplora server.
   */
  fallbackUntil: number | null = null;

  /**
   * The cooldown period (in milliseconds) before switching back to the esplora server.
   */
  static readonly fallbackCooldownMs = 5 * 60 * 1000; // 5 minutes

  /**
   * Hard timeout for reading a single block (2 minutes).
   */
  static readonly readHardTimeoutMs = 2 * 60 * 1000;

  /**
   * Per-block failure counter. Keyed by block height. Cleared on success
   * for that height, AND cleared once we poison-skip the block. Prevents
   * the "stuck forever on block 869,599" loop from 2026-05-05 by giving up
   * on a specific height after a small number of consecutive failures.
   */
  private failureCount: Map<number, number> = new Map();

  /**
   * After this many consecutive failures on the *same* block height, the
   * block is upserted into ordpool_stats_skipped and excluded from the
   * missing-stats query. Recovery: DELETE FROM ordpool_stats_skipped;
   */
  static readonly POISON_THRESHOLD = 3;

  /**
   * Wall-clock timestamp of the last per-block successful save. Read by the
   * /api/v1/health/indexer-progress route to prove the indexer is making
   * progress; the heartbeat script alerts when this goes stale.
   */
  private lastSuccessAt: number | null = null;

  getLastSuccessAt(): Date | null {
    return this.lastSuccessAt === null ? null : new Date(this.lastSuccessAt);
  }

  /**
   * Rolling window of recent successful save timestamps (ms since epoch),
   * capped at RATE_WINDOW_SIZE. Used to compute blocks-per-minute for the
   * /health/indexer-progress endpoint so the frontend can show an ETA on
   * queued blocks. Bounded array; oldest entry shifts off when full.
   */
  private static readonly RATE_WINDOW_SIZE = 50;
  private static readonly RATE_MIN_SAMPLES = 5;
  private successWindow: number[] = [];

  /**
   * Returns the current indexing rate in blocks-per-minute over the rolling
   * window, or `null` when there aren't enough recent samples (e.g. shortly
   * after process start, or after a long idle period).
   */
  getBlocksPerMinute(): number | null {
    if (this.successWindow.length < OrdpoolMissingStats.RATE_MIN_SAMPLES) {
      return null;
    }
    const oldest = this.successWindow[0];
    const newest = this.successWindow[this.successWindow.length - 1];
    const spanMs = newest - oldest;
    if (spanMs <= 0) {
      return null;
    }
    // (n-1) intervals across spanMs gives the per-block period.
    const blocks = this.successWindow.length - 1;
    return (blocks / spanMs) * 60_000;
  }

  /**
   * Indicates whether a task is currently running.
   * Prevents overlapping task executions.
   */
  isTaskRunning = false;

  /**
   * All transactions of a block in one answer. An answer that misses some would
   * be saved as wrong stats that nobody looks at again, so it counts as a failure.
   */
  private async readFromEsplora({ id, txCount }: { id: string; txCount: number }): Promise<TransactionSimplePlus[]> {
    const transactions = await bitcoinApi.$getTxsForBlock(id);
    if (transactions.length !== txCount) {
      throw new Error(`the esplora server gave ${transactions.length} of ${txCount} transactions`);
    }
    return transactions;
  }

  /** `getblock` with verbosity 2: the stats need none of the outputs a block spends. */
  private async readFromCore(id: string): Promise<TransactionSimplePlus[]> {
    return convertVerboseBlockToSimplePlus(await bitcoinCore.getBlock(id, 2));
  }

  /**
   * Processes ordpool statistics for blocks without ordpool stats.
   * Respects batch size and switches between the esplora server and Bitcoin Core as needed.
   *
   * @param batchSize - Number of blocks to process in a single run.
   * @returns {Promise<boolean>} - True if at least one block was processed successfully, false otherwise.
   */
  async processMissingStats(batchSize: number): Promise<boolean> {

    if (this.isTaskRunning) {
      logger.info('Missing Stats task is still running. Skipping new instance.', 'Ordpool');
      return false;
    }

    this.isTaskRunning = true;
    let processedCount = 0;
    let failedCount = 0;

    const firstInscriptionHeight = getFirstInscriptionHeight(config.MEMPOOL.NETWORK);

    try {
      const blocksToProcess = await ordpoolBlocksRepository.getBlocksWithoutOrdpoolStatsInRange(
        firstInscriptionHeight,
        batchSize
      );

      if (!blocksToProcess.length) {
        logger.debug('Missing Stats: No more blocks to process.', 'Ordpool');
        return false;
      }

      for (const block of blocksToProcess) {
        const now = Date.now();

        // Check if fallback period has expired
        if (this.fallbackUntil !== null && now > this.fallbackUntil) {
          logger.info('Missing Stats: Fallback period expired. Switching back to the esplora server.', 'Ordpool');
          this.fallbackUntil = null;
        }

        try {
          const source = this.fallbackUntil !== null ? 'Bitcoin Core' : 'esplora';
          const t0 = Date.now();
          const transactions = await withTimeout(
            source === 'esplora' ? this.readFromEsplora(block) : this.readFromCore(block.id),
            OrdpoolMissingStats.readHardTimeoutMs, `${source} block #${block.height}`,
          );
          const t1 = Date.now();
          const ordpoolStats = await DigitalArtifactAnalyserService.analyseTransactions(transactions);
          const t2 = Date.now();

          await ordpoolBlocksRepository.saveBlockOrdpoolStatsInDatabase({
            id: block.id,
            height: block.height,
            extras: { ordpoolStats },
          });
          const t3 = Date.now();

          logger.info(`Missing Stats: Block #${block.height} | ${transactions.length} txs | ${source}: ${t1-t0}ms | analyse: ${t2-t1}ms | save: ${t3-t2}ms | total: ${t3-t0}ms`, 'Ordpool');

          processedCount++;
          this.lastSuccessAt = Date.now();
          this.successWindow.push(this.lastSuccessAt);
          if (this.successWindow.length > OrdpoolMissingStats.RATE_WINDOW_SIZE) {
            this.successWindow.shift();
          }
          this.failureCount.delete(block.height);
        } catch (error) {
          // Per-block failure path (introduced 2026-05-05 after block 869,599's
          // corrupt brotli inscription crashed the parser and the indexer
          // looped on it for hours). Track failures per height; after K
          // consecutive same-block failures, poison-skip the block and move on.
          // Only catastrophic *batch-wide* failure (e.g. DB outage where every
          // block fails) bubbles up to the indexer for cooldown — the case
          // where `processedCount === 0 && failedCount > 0` at end of batch.
          failedCount++;
          const errMsg = error instanceof Error ? error.message : String(error);

          const count = (this.failureCount.get(block.height) ?? 0) + 1;
          this.failureCount.set(block.height, count);

          logger.warn(`Missing Stats: block #${block.height} failed (attempt ${count}/${OrdpoolMissingStats.POISON_THRESHOLD}): ${errMsg}`, 'Ordpool');

          // Read the next block(s) from Bitcoin Core in case the esplora server is unhappy.
          this.fallbackUntil = Date.now() + OrdpoolMissingStats.fallbackCooldownMs;
          logger.warn(`Missing Stats: reading blocks from Bitcoin Core instead of the esplora server for the next ${OrdpoolMissingStats.fallbackCooldownMs / 60_000} minutes`, 'Ordpool');

          if (count >= OrdpoolMissingStats.POISON_THRESHOLD) {
            logger.err(`Missing Stats: POISON-SKIPPING block #${block.height} after ${count} consecutive failures. Last error: ${errMsg}`, 'Ordpool');
            try {
              await ordpoolSkippedBlocksRepository.upsertSkippedBlock(block.height, block.id, errMsg);
              this.failureCount.delete(block.height);
            } catch (skipErr) {
              const skipMsg = skipErr instanceof Error ? skipErr.message : String(skipErr);
              logger.err(`Missing Stats: failed to write to ordpool_stats_skipped for block #${block.height}: ${skipMsg}`, 'Ordpool');
            }
          }
        }
      }
    } finally {
      this.isTaskRunning = false;
    }

    if (processedCount === 0 && failedCount > 0) {
      throw new Error(`All ${failedCount} blocks in batch failed; aborting batch for indexer cooldown`);
    }

    return processedCount > 0;
  }
}


export default new OrdpoolMissingStats();
