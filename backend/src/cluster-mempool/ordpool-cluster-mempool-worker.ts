/**
 * Worker thread that owns the ClusterMempool and its block projection, so that
 * relinearization and block assembly do not block the main thread's event loop.
 *
 * The worker holds a copy of the mempool with only the fields ClusterMempool reads
 * (txid, inputs, output count, fee, weight, sigops, order) and runs the unchanged
 * ClusterMempool code on it. What ClusterMempool writes back onto a transaction
 * (effectiveFeePerVsize, clusterId, chunkIndex, ancestors, descendants) is recorded
 * in write order and sent to the main thread, which applies it to the real mempool
 * objects exactly as ClusterMempool.writeBackTx does (ordpool-cluster-mempool-client.ts).
 *
 * Protocol: one request at a time, one reply per request.
 *   { type: 'build', txs, accelerations, blocksAmount }
 *   { type: 'apply', added, removed, accelerations, blocksAmount }
 * Reply: { writes, clusters, removedClusterIds, blocks, clusterCount, txCount }
 * or { error } when the request threw.
 */
import { parentPort } from 'worker_threads';
import { ClusterMempool, Cluster } from './cluster-mempool';
import { ClusterTx } from './depgraph';
import { seededRandom, setLinearizeRandom } from './linearize';
import { CpfpClusterData } from '../mempool.interfaces';

/** The fields of a mempool transaction that ClusterMempool reads. */
export interface ClusterLiteTx {
  idx: number;
  txid: string;
  fee: number;
  weight: number;
  sigops?: number;
  order?: number;
  voutCount: number;
  vin: { txid: string; vout: number; is_coinbase: boolean }[];
}

/** One ClusterMempool.writeBackTx call, in call order. */
export interface ClusterWriteBack {
  txid: string;
  effectiveFeePerVsize: number;
  clusterId: number;
  chunkIndex: number;
  ancestors: { txid: string; fee: number; weight: number }[];
  descendants: { txid: string; fee: number; weight: number }[];
}

export interface ClusterWorkerReply {
  writes: ClusterWriteBack[];
  /** Cluster data (as getCluster returns it) for every cluster written back in this request. */
  clusters: [number, CpfpClusterData | null][];
  /** Cluster ids that existed before this request and do not exist after it. */
  removedClusterIds: number[];
  /** getBlocks(blocksAmount): per block, the tx indexes, plus weight and sigops. */
  blocks: { txs: Int32Array; weight: number; sigops: number }[];
  clusterCount: number;
  txCount: number;
  /** Transactions in the worker's copy of the mempool; equals the main mempool's size. */
  mirrorTxCount: number;
}

interface LiteMempoolTx {
  txid: string;
  fee: number;
  weight: number;
  sigops?: number;
  order?: number;
  vin: { txid: string; vout: number; is_coinbase: boolean }[];
  vout: { length: number };
}

function toMempoolTx(tx: ClusterLiteTx): LiteMempoolTx {
  return {
    txid: tx.txid,
    fee: tx.fee,
    weight: tx.weight,
    sigops: tx.sigops,
    order: tx.order,
    vin: tx.vin,
    vout: { length: tx.voutCount },
  };
}

let mempool: { [txid: string]: LiteMempoolTx } = {};
let mirrorTxCount = 0;
const idxOf = new Map<string, number>();
let clusterMempool: ClusterMempool | null = null;

// Recording hooks. They wrap the private write-back methods of ClusterMempool in this
// worker's module instance only; the main thread's ClusterMempool is untouched.
let writes: ClusterWriteBack[] = [];
let writtenClusters = new Set<number>();
const proto = ClusterMempool.prototype as any;
const writeBackTx = proto.writeBackTx;
proto.writeBackTx = function (cluster: Cluster, clusterTx: ClusterTx, chunkIdx: number, chunkFeerate: number, chunkSet: Set<ClusterTx> | null): void {
  writeBackTx.call(this, cluster, clusterTx, chunkIdx, chunkFeerate, chunkSet);
  const tx = mempool[clusterTx.txid] as any;
  if (tx) {
    writes.push({
      txid: clusterTx.txid,
      effectiveFeePerVsize: tx.effectiveFeePerVsize,
      clusterId: tx.clusterId,
      chunkIndex: tx.chunkIndex,
      ancestors: tx.ancestors,
      descendants: tx.descendants,
    });
  }
};
const writeBackCluster = proto.writeBackCluster;
proto.writeBackCluster = function (cluster: Cluster): void {
  writtenClusters.add(cluster.id);
  writeBackCluster.call(this, cluster);
};

function clusterIds(): Set<number> {
  return new Set<number>(clusterMempool ? (clusterMempool as any).clusters.keys() : []);
}

function reply(before: Set<number>, blocksAmount: number): ClusterWorkerReply {
  const cm = clusterMempool as ClusterMempool;
  const after = clusterIds();
  const removedClusterIds: number[] = [];
  for (const id of before) {
    if (!after.has(id)) {
      removedClusterIds.push(id);
    }
  }
  const clusters: [number, CpfpClusterData | null][] = [];
  for (const id of writtenClusters) {
    if (after.has(id)) {
      clusters.push([id, cm.getCluster(id)]);
    }
  }
  const blocks = cm.getBlocks(blocksAmount).map(block => {
    const txs = new Int32Array(block.txids.length);
    for (let i = 0; i < block.txids.length; i++) {
      txs[i] = idxOf.get(block.txids[i]) as number;
    }
    return { txs, weight: block.weight, sigops: block.sigops };
  });
  const result: ClusterWorkerReply = {
    writes,
    clusters,
    removedClusterIds,
    blocks,
    clusterCount: cm.getClusterCount(),
    txCount: cm.getTxCount(),
    mirrorTxCount,
  };
  writes = [];
  writtenClusters = new Set();
  return result;
}

export function handleRequest(params: any): ClusterWorkerReply {
  writes = [];
  writtenClusters = new Set();
  if (params.type === 'build') {
    // a seed (tests only) makes the linearization's tie-breaks the same sequence as in the
    // main thread; without one they draw from Math.random
    setLinearizeRandom(typeof params.seed === 'number' ? seededRandom(params.seed) : Math.random);
    mempool = {};
    mirrorTxCount = 0;
    idxOf.clear();
    for (const tx of params.txs as ClusterLiteTx[]) {
      mempool[tx.txid] = toMempoolTx(tx);
      idxOf.set(tx.txid, tx.idx);
      mirrorTxCount++;
    }
    const before = new Set<number>();
    clusterMempool = new ClusterMempool(mempool as any, params.accelerations);
    return reply(before, params.blocksAmount);
  }
  if (params.type === 'apply') {
    if (!clusterMempool) {
      throw new Error('apply before build');
    }
    const before = clusterIds();
    // the main thread has already applied these to its mempool when it sends the diff
    const removed: LiteMempoolTx[] = [];
    for (const txid of params.removed as string[]) {
      const tx = mempool[txid];
      if (tx) {
        removed.push(tx);
        delete mempool[txid];
        idxOf.delete(txid);
        mirrorTxCount--;
      } else {
        // a removed tx the mirror never held (e.g. a block tx that never was in the mempool)
        removed.push({ txid, fee: 0, weight: 0, vin: [], vout: { length: 0 } });
      }
    }
    const added: LiteMempoolTx[] = [];
    for (const tx of params.added as ClusterLiteTx[]) {
      const liteTx = toMempoolTx(tx);
      if (!mempool[tx.txid]) {
        mirrorTxCount++;
      }
      mempool[tx.txid] = liteTx;
      idxOf.set(tx.txid, tx.idx);
      added.push(liteTx);
    }
    clusterMempool.applyMempoolChange({ added: added as any, removed: removed as any, accelerations: params.accelerations });
    return reply(before, params.blocksAmount);
  }
  throw new Error(`unknown request type ${params?.type}`);
}

if (parentPort) {
  parentPort.on('message', (params) => {
    let result: ClusterWorkerReply;
    try {
      result = handleRequest(params);
    } catch (e) {
      parentPort?.postMessage({ error: e instanceof Error ? (e.stack || e.message) : String(e) });
      return;
    }
    parentPort?.postMessage(result, result.blocks.map(b => b.txs.buffer as ArrayBuffer));
  });
}
