import * as path from 'path';
import { Worker } from 'worker_threads';
import { CpfpClusterData, MempoolTransactionExtended } from '../mempool.interfaces';
import { MempoolDiff, ProjectedBlock } from './cluster-mempool';
import type { ClusterLiteTx, ClusterWorkerReply } from './ordpool-cluster-mempool-worker';
import logger from '../logger';

/**
 * Main-thread side of the cluster mempool worker (ordpool-cluster-mempool-worker.ts).
 *
 * Holds the same answers ClusterMempool gives on the main thread, computed in the
 * worker: the projected blocks of the last change, the cluster of every tx for
 * /api/v1/cpfp and the websocket, and the write-back onto the real mempool objects.
 *
 * Differences to ClusterMempool, all on purpose:
 *   - applyMempoolChange and $ready are async; callers await them before they read
 *     getBlocks, so getBlocks always describes the state after the last change.
 *   - getBlocks(n) answers only n === blocksAmount, the amount every caller uses;
 *     the worker computes it once per change.
 *
 * Transactions travel to the worker as numeric indexes (reused after removal), so the
 * projected blocks come back as Int32Arrays and no txid string is serialised per poll.
 */
export class OrdpoolClusterMempoolClient {
  private static worker: Worker | null = null;
  /**
   * Old-generation limit of the worker's own heap. Without it the process-wide
   * --max-old-space-size applies to the worker as well, and a runaway worker plus the main heap
   * can reach the unit's memory limit, where the OOM kill takes the whole backend down. At the
   * limit the worker ends with ERR_WORKER_OUT_OF_MEMORY, the change fails and the next attempt
   * rebuilds the worker from the mempool.
   */
  public static maxOldGenerationSizeMb = 1024;
  /**
   * Seed of the linearization's tie-breaks, sent with every build (tests only, to compare the
   * worker with an in-thread ClusterMempool seeded alike). null: Math.random, as in production.
   */
  public static linearizeSeed: number | null = null;
  private static workerLimitMb = new WeakMap<Worker, number>();
  /** Serialises requests on the shared worker: one request in flight at a time. */
  private static queue: Promise<unknown> = Promise.resolve();
  /** The client whose build the worker currently holds. */
  private static owner: OrdpoolClusterMempoolClient | null = null;

  private idxToTxid: string[] = [];
  private txidToIdx = new Map<string, number>();
  private freeIdx: number[] = [];

  private blocks: ProjectedBlock[] = [];
  private clusterData = new Map<number, CpfpClusterData>();
  private txCluster = new Map<string, { clusterId: number; chunkIndex: number }>();
  private clusterCount = 0;
  private txCount = 0;
  private mirrorTxCount = 0;
  private broken = false;
  /** The worker instance this client's state lives in; a new worker starts empty. */
  private builtOn: Worker | null = null;
  private readyPromise: Promise<void>;

  constructor(
    private mempool: { [txid: string]: MempoolTransactionExtended },
    private accelerations: { [txid: string]: { feeDelta: number } } = {},
    private blocksAmount: number,
  ) {
    this.readyPromise = this.enqueue(() => this.$build());
  }

  /** Resolves when the initial build (ClusterMempool's constructor) has been written back. */
  public $ready(): Promise<void> {
    return this.readyPromise;
  }

  /**
   * ClusterMempool.applyMempoolChange in the worker. `diff.added` must already be in the
   * mempool object; `diff.removed` may still be in it (the callers delete them after this
   * call resolves, see mempool.ts and blocks.ts).
   *
   * A worker that fails is rebuilt from the mempool and the change applied once more, so a
   * poll does not fail because of the worker; a second failure rejects.
   */
  public applyMempoolChange(diff: MempoolDiff): Promise<void> {
    const accelerations = this.feeDeltas(diff.accelerations);
    const removed = diff.removed.map(tx => tx.txid);
    const added = diff.added;
    return this.enqueue(async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          await this.applyOnce(added, removed, accelerations);
          return;
        } catch (e) {
          if (attempt >= 2) {
            throw e;
          }
        }
      }
    });
  }

  private async applyOnce(added: MempoolTransactionExtended[], removed: string[], accelerations: { [txid: string]: { feeDelta: number } }): Promise<void> {
    let addedTxs = added;
    if (this.broken || OrdpoolClusterMempoolClient.owner !== this || OrdpoolClusterMempoolClient.worker !== this.builtOn) {
      // the worker failed, was replaced or holds another client's build: start over from the mempool
      // as it is now, which already holds the added txs and may still hold the removed ones
      this.accelerations = accelerations;
      await this.$build();
      addedTxs = [];
    }
    for (const txid of removed) {
      const idx = this.txidToIdx.get(txid);
      if (idx !== undefined) {
        this.txidToIdx.delete(txid);
        this.freeIdx.push(idx);
      }
    }
    const addedLite = addedTxs.map(tx => this.toLite(tx));
    this.accelerations = accelerations;
    const result = await this.request({ type: 'apply', added: addedLite, removed, accelerations, blocksAmount: this.blocksAmount });
    // the removed txs are still in the mempool object until this resolves, so getClusterForApi
    // keeps answering for them with the cluster they were in
    for (const txid of removed) {
      this.txCluster.delete(txid);
    }
    this.applyResult(result);
  }

  public getBlocks(n: number): ProjectedBlock[] {
    if (n !== this.blocksAmount) {
      throw new Error(`OrdpoolClusterMempoolClient.getBlocks(${n}): only ${this.blocksAmount} blocks are projected`);
    }
    return this.blocks;
  }

  /** Same answer as ClusterMempool.getClusterForApi. */
  public getClusterForApi(txid: string): (CpfpClusterData & { chunkIndex: number }) | null {
    const info = this.txCluster.get(txid);
    if (!info) {
      return null;
    }
    const cluster = this.clusterData.get(info.clusterId);
    if (!cluster || cluster.txs.length <= 1) {
      return null;
    }
    return { ...cluster, chunkIndex: info.chunkIndex };
  }

  public getClusterCount(): number {
    return this.clusterCount;
  }

  public getTxCount(): number {
    return this.txCount;
  }

  /** Transactions in the worker's copy of the mempool. */
  public getMirrorTxCount(): number {
    return this.mirrorTxCount;
  }

  private async $build(): Promise<void> {
    this.idxToTxid = [];
    this.txidToIdx.clear();
    this.freeIdx = [];
    this.clusterData.clear();
    this.txCluster.clear();
    const txs: ClusterLiteTx[] = [];
    for (const txid in this.mempool) {
      txs.push(this.toLite(this.mempool[txid]));
    }
    const worker = OrdpoolClusterMempoolClient.getWorker();
    OrdpoolClusterMempoolClient.owner = this;
    const seed = OrdpoolClusterMempoolClient.linearizeSeed;
    const result = await this.request({ type: 'build', txs, accelerations: this.feeDeltas(this.accelerations), blocksAmount: this.blocksAmount, ...(seed === null ? {} : { seed }) });
    this.broken = false;
    this.builtOn = worker;
    this.applyResult(result);
  }

  private toLite(tx: MempoolTransactionExtended): ClusterLiteTx {
    let idx = this.txidToIdx.get(tx.txid);
    if (idx === undefined) {
      idx = this.freeIdx.length ? this.freeIdx.pop() as number : this.idxToTxid.length;
      this.idxToTxid[idx] = tx.txid;
      this.txidToIdx.set(tx.txid, idx);
    }
    return {
      idx,
      txid: tx.txid,
      fee: tx.fee,
      weight: tx.weight,
      sigops: tx.sigops,
      order: tx.order,
      voutCount: tx.vout.length,
      vin: tx.vin.map(vin => ({ txid: vin.txid, vout: vin.vout, is_coinbase: vin.is_coinbase })),
    };
  }

  private feeDeltas(accelerations: { [txid: string]: { feeDelta: number } }): { [txid: string]: { feeDelta: number } } {
    const result: { [txid: string]: { feeDelta: number } } = {};
    for (const txid in accelerations) {
      result[txid] = { feeDelta: accelerations[txid]?.feeDelta };
    }
    return result;
  }

  /** Applies the worker's write-back to the real mempool objects, as ClusterMempool.writeBackTx does. */
  private applyResult(result: ClusterWorkerReply): void {
    for (const write of result.writes) {
      const tx = this.mempool[write.txid];
      if (tx) {
        if (tx.effectiveFeePerVsize !== write.effectiveFeePerVsize || tx.clusterId !== write.clusterId) {
          tx.cpfpDirty = true;
        }
        tx.effectiveFeePerVsize = write.effectiveFeePerVsize;
        tx.clusterId = write.clusterId;
        tx.chunkIndex = write.chunkIndex;
        tx.cpfpChecked = true;
        tx.ancestors = write.ancestors;
        tx.descendants = write.descendants;
      }
      this.txCluster.set(write.txid, { clusterId: write.clusterId, chunkIndex: write.chunkIndex });
    }
    for (const id of result.removedClusterIds) {
      this.clusterData.delete(id);
    }
    for (const [id, data] of result.clusters) {
      if (data) {
        this.clusterData.set(id, data);
      } else {
        this.clusterData.delete(id);
      }
    }
    this.blocks = result.blocks.map(block => {
      const txids: string[] = new Array(block.txs.length);
      for (let i = 0; i < block.txs.length; i++) {
        txids[i] = this.idxToTxid[block.txs[i]];
      }
      return { txids, weight: block.weight, sigops: block.sigops };
    });
    this.clusterCount = result.clusterCount;
    this.txCount = result.txCount;
    this.mirrorTxCount = result.mirrorTxCount;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = OrdpoolClusterMempoolClient.queue.then(task, task);
    OrdpoolClusterMempoolClient.queue = run.catch(() => undefined);
    return run;
  }

  private request(message: object): Promise<ClusterWorkerReply> {
    const worker = OrdpoolClusterMempoolClient.getWorker();
    const limitMb = OrdpoolClusterMempoolClient.workerLimitMb.get(worker);
    return new Promise<ClusterWorkerReply>((resolve, reject) => {
      const cleanup = (): void => {
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
      };
      const fail = (error: Error): void => {
        cleanup();
        this.broken = true;
        if ((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY') {
          logger.err(`cluster mempool worker ran out of memory at its limit of maxOldGenerationSizeMb ${limitMb}, the next attempt rebuilds it from the mempool: ${error.message}`);
        } else {
          logger.err(`cluster mempool worker failed, the next change rebuilds it from the mempool: ${error.message}`);
        }
        reject(error);
      };
      const onMessage = (reply: ClusterWorkerReply & { error?: string }): void => {
        if (reply.error) {
          fail(new Error(reply.error));
          return;
        }
        cleanup();
        resolve(reply);
      };
      const onError = (error: Error): void => fail(error);
      const onExit = (code: number): void => fail(new Error(`worker exited with code ${code}`));
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      worker.postMessage(message);
    });
  }

  private static getWorker(): Worker {
    if (!OrdpoolClusterMempoolClient.worker) {
      // compiled: the .js next to this file; under ts-node or ts-jest: the .ts, compiled by ts-node in the worker
      const isTs = __filename.endsWith('.ts');
      const file = path.resolve(__dirname, isTs ? './ordpool-cluster-mempool-worker.ts' : './ordpool-cluster-mempool-worker.js');
      // env: this module's view of process.env (the same object outside a test runner's sandbox)
      const maxOldGenerationSizeMb = OrdpoolClusterMempoolClient.maxOldGenerationSizeMb;
      const worker = new Worker(file, {
        env: { ...process.env },
        resourceLimits: { maxOldGenerationSizeMb },
        ...(isTs ? { execArgv: ['-r', 'ts-node/register/transpile-only'] } : {}),
      });
      OrdpoolClusterMempoolClient.workerLimitMb.set(worker, maxOldGenerationSizeMb);
      worker.once('online', () => logger.info(`cluster mempool worker started (maxOldGenerationSizeMb ${maxOldGenerationSizeMb})`));
      worker.unref();
      // A failed worker reports 'error' and later 'exit', and by then a replacement may already
      // be serving requests: only the worker that failed is dropped.
      const drop = (): void => {
        if (OrdpoolClusterMempoolClient.worker === worker) { OrdpoolClusterMempoolClient.worker = null; }
      };
      worker.once('error', drop);
      worker.once('exit', drop);
      OrdpoolClusterMempoolClient.worker = worker;
    }
    return OrdpoolClusterMempoolClient.worker;
  }

  /** Stops the shared worker (tests and shutdown). */
  public static async $terminate(): Promise<void> {
    const worker = OrdpoolClusterMempoolClient.worker;
    OrdpoolClusterMempoolClient.worker = null;
    if (worker) {
      await worker.terminate();
    }
  }
}
