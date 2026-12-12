/**
 * Replays a real mempool through the production mempool path, without bitcoind,
 * electrs, MariaDB or Redis, and measures how long each step blocks the event loop.
 *
 * Input: esplora-shaped transactions (`{ [txid]: IEsploraApi.Transaction }`), the
 * shape ordpool-electrs serves on `/mempool/txs`, converted from a Core snapshot
 * (mempool.dat + `getrawmempool true`). Prevouts exist only where the parent is
 * itself in the mempool, because the snapshot carries no UTXO set.
 *
 * Driven code is the real code: `memPool.$setMempool`, `memPool.$updateMempool`,
 * `websocketHandler.$handleMempoolChange` (via the async mempool callback),
 * `ClusterMempool`, `mempoolBlocks`. Only IO is replaced: the esplora fetch of new
 * transactions returns clones from the snapshot and yields one macrotask, as a
 * network round trip would.
 *
 * Churn per poll: CHURN transactions without in-mempool children leave, CHURN
 * transactions that left earlier come back as fresh objects. Every BLOCK_EVERY-th
 * poll additionally removes the first projected block, as the poll after a block does.
 *
 * Usage (from backend/):
 *   MEMPOOL_CONFIG_FILE=<config.json> SNAPSHOT=<mempool-esplora.json> \
 *   CHURN=300 POLLS=30 CLIENTS=50 BLOCK_EVERY=10 \
 *   node --max-old-space-size=12288 -r ts-node/register/transpile-only scripts/ordpool-mempool-replay.ts
 *
 * Optional: OUT=<file.json> writes every poll's breakdown; DIGEST=1 prints a sha256 per poll
 * over everything the poll produces (projected blocks, deltas, websocket payloads, per-tx
 * fields), so two code versions can be compared byte for byte on the same snapshot and seed;
 * MICRO=1 times classifyTransaction and the txid diff in isolation after startup and exits.
 */
import * as fs from 'fs';
import { createHash } from 'crypto';
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'perf_hooks';
import config from '../src/config';
import memPool from '../src/api/mempool';
import mempoolBlocks from '../src/api/mempool-blocks';
import websocketHandler from '../src/api/websocket-handler';
import transactionUtils from '../src/api/transaction-utils';
import { Common } from '../src/api/common';
import { MempoolTransactionExtended } from '../src/mempool.interfaces';

const SNAPSHOT = process.env.SNAPSHOT as string;
const CHURN = Number(process.env.CHURN || 300);
const POLLS = Number(process.env.POLLS || 30);
const CLIENTS = Number(process.env.CLIENTS || 50);
const BLOCK_EVERY = Number(process.env.BLOCK_EVERY || 0);
const SEED = Number(process.env.SEED || 21);
const OUT = process.env.OUT;

let seed = SEED;
function random(): number {
  // mulberry32, deterministic across runs
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}

// ---- timing instrumentation ------------------------------------------------
type Bucket = { ms: number; calls: number };
let buckets: Record<string, Bucket> = {};
const stack: string[] = [];
function add(label: string, ms: number): void {
  const b = buckets[label] || (buckets[label] = { ms: 0, calls: 0 });
  b.ms += ms;
  b.calls++;
}
/** Wraps obj[name]; sync and async. Nested wrapped calls are reported on their own and also inside their parent. */
function wrap(obj: any, name: string, label: string, opts: { skipWhenInside?: string } = {}): void {
  const orig = obj[name];
  obj[name] = function (...args: any[]) {
    if (opts.skipWhenInside && stack.includes(opts.skipWhenInside)) {
      return orig.apply(this, args);
    }
    const t0 = performance.now();
    stack.push(label);
    let result;
    try {
      result = orig.apply(this, args);
    } catch (e) {
      stack.pop();
      add(label, performance.now() - t0);
      throw e;
    }
    if (result && typeof result.then === 'function') {
      return result.finally(() => {
        const i = stack.lastIndexOf(label);
        if (i >= 0) stack.splice(i, 1);
        add(label, performance.now() - t0);
      });
    }
    stack.pop();
    add(label, performance.now() - t0);
    return result;
  };
}

let stringifyMs = 0;
let stringifyBytes = 0;
const origStringify = JSON.stringify;
(JSON as any).stringify = function (...args: any[]) {
  const t0 = performance.now();
  const s = (origStringify as any).apply(JSON, args);
  stringifyMs += performance.now() - t0;
  stringifyBytes += s ? s.length : 0;
  return s;
};

// ---- fake websocket clients ------------------------------------------------
let sentBytes = 0;
function makeClients(n: number): Set<any> {
  const clients = new Set<any>();
  for (let i = 0; i < n; i++) {
    clients.add({
      readyState: 1, // WebSocket.OPEN
      bufferedAmount: 0,
      'want-stats': true,
      'want-mempool-blocks': true,
      // one in ten clients watches projected block 0, as the mempool block view does
      'track-mempool-block': i % 10 === 0 ? 0 : -1,
      send: (data: string) => { sentBytes += data.length; },
      terminate: () => {},
    });
  }
  return clients;
}

// ---- snapshot ----------------------------------------------------------------
function cloneTx(tx: any): any {
  return structuredClone(tx);
}

// ---- worker transport probe ---------------------------------------------------
// Main-thread cost of talking to the cluster mempool worker, per request:
// - post: postMessage itself (structured-clone serialisation of the request, synchronous)
// - recvGap: time from the last 1 ms tick to the 'message' event, i.e. the event-loop block in
//   which the reply is deserialised (upper bound: anything else in that tick counts too)
// - deser: v8.deserialize of the same reply on its own (proxy for the clone cost, not part of the run)
// - apply: applyResult (write-back into the mempool objects, maps, block txids)
// Bytes are v8.serialize lengths of request and reply.
type TransportRow = { type: string; reqKb: number; postMs: number; replyKb: number; deserMs: number; recvGapMs: number; applyMs: number; writes: number; clusters: number };
let transportRows: TransportRow[] = [];
function installWorkerTransportProbe(): void {
  if (!process.env.RECV) {
    return;
  }
  const v8 = require('v8');
  const { Worker } = require('worker_threads');
  let tick = performance.now();
  setInterval(() => { tick = performance.now(); }, 1).unref();
  let pending: TransportRow | null = null;
  const origPost = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg: any, transfer?: any) {
    const t0 = performance.now();
    const r = origPost.call(this, msg, transfer);
    const postMs = performance.now() - t0;
    pending = { type: msg?.type, reqKb: +(v8.serialize(msg).length / 1024).toFixed(0), postMs: +postMs.toFixed(1), replyKb: 0, deserMs: 0, recvGapMs: 0, applyMs: 0, writes: 0, clusters: 0 };
    return r;
  };
  const origEmit = Worker.prototype.emit;
  Worker.prototype.emit = function (event: string, ...args: any[]) {
    if (event === 'message' && pending) {
      pending.recvGapMs = +(performance.now() - tick).toFixed(1);
      const reply = args[0];
      if (reply && !reply.error) {
        const buf = v8.serialize(reply);
        const t0 = performance.now();
        v8.deserialize(buf);
        pending.deserMs = +(performance.now() - t0).toFixed(1);
        pending.replyKb = +(buf.length / 1024).toFixed(0);
        pending.writes = reply.writes?.length ?? 0;
        pending.clusters = reply.clusters?.length ?? 0;
      }
    }
    return origEmit.call(this, event, ...args);
  };
  let OrdpoolClusterMempoolClient: any;
  try {
    OrdpoolClusterMempoolClient = require('../src/cluster-mempool/ordpool-cluster-mempool-client').OrdpoolClusterMempoolClient;
  } catch (e) {
    return; // no worker in this code version
  }
  const origApply = OrdpoolClusterMempoolClient.prototype.applyResult;
  OrdpoolClusterMempoolClient.prototype.applyResult = function (result: any) {
    const t0 = performance.now();
    const r = origApply.call(this, result);
    if (pending) {
      pending.applyMs = +(performance.now() - t0).toFixed(1);
      transportRows.push(pending);
      pending = null;
    }
    return r;
  };
}
function printWorkerTransport(label: string): void {
  if (!process.env.RECV) {
    return;
  }
  for (const row of transportRows) {
    console.log(`transport ${label}: ${origStringify(row)}`);
  }
  transportRows = [];
}

async function main(): Promise<void> {
  if (!SNAPSHOT) {
    throw new Error('SNAPSHOT env var missing');
  }
  console.log(`config: CLUSTER_MEMPOOL=${config.MEMPOOL.CLUSTER_MEMPOOL} RUST_GBT=${config.MEMPOOL.RUST_GBT} POLL_RATE_MS=${config.MEMPOOL.POLL_RATE_MS} MEMPOOL_BLOCKS_AMOUNT=${config.MEMPOOL.MEMPOOL_BLOCKS_AMOUNT} node=${process.version}`);
  const t0 = performance.now();
  const store: { [txid: string]: any } = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  const allTxids = Object.keys(store);
  console.log(`loaded ${allTxids.length} txs in ${(performance.now() - t0).toFixed(0)} ms`);

  // children per tx inside the snapshot, to pick leaves for removal
  const childrenOf = new Map<string, Set<string>>();
  for (const txid of allTxids) {
    for (const vin of store[txid].vin) {
      if (store[vin.txid]) {
        if (!childrenOf.has(vin.txid)) childrenOf.set(vin.txid, new Set());
        childrenOf.get(vin.txid)!.add(txid);
      }
    }
  }

  const current = new Set<string>(allTxids);
  const heldOut: string[] = [];
  function hasChildInMempool(txid: string): boolean {
    const c = childrenOf.get(txid);
    if (!c) return false;
    for (const child of c) if (current.has(child)) return true;
    return false;
  }
  function pickLeaves(n: number): string[] {
    const arr = Array.from(current);
    const picked: string[] = [];
    let guard = 0;
    while (picked.length < n && guard++ < n * 50) {
      const txid = arr[Math.floor(random() * arr.length)];
      if (current.has(txid) && !hasChildInMempool(txid)) {
        current.delete(txid);
        picked.push(txid);
      }
    }
    return picked;
  }
  // hold out the first batch of "new" transactions
  heldOut.push(...pickLeaves(CHURN));

  // esplora fetch of new txs: clones from the snapshot, one macrotask of IO
  // (the clone is harness cost, reported as its own bucket and excluded from the unattributed rest)
  (transactionUtils as any).$getMempoolTransactionsExtended = async (txids: string[]) => {
    await new Promise(r => setImmediate(r));
    const t = performance.now();
    const txs = txids.filter(id => store[id]).map(id => cloneTx(store[id]));
    add('harness: clone fetched txs (not production)', performance.now() - t);
    const t2 = performance.now();
    const extended = txs.map(tx => transactionUtils.extendMempoolTransaction(tx));
    add('updateMempool: extendMempoolTransaction (new txs)', performance.now() - t2);
    return extended;
  };

  const fakeServer: any = { clients: makeClients(CLIENTS) };
  websocketHandler.addWebsocketServer(fakeServer);
  // the callback is bound again after the instrumentation is installed
  memPool.setAsyncMempoolChangedCallback(websocketHandler.$handleMempoolChange.bind(websocketHandler));

  // startup path: the mempool cache as Redis/disk would hand it over
  const initial: { [txid: string]: MempoolTransactionExtended } = {};
  for (const txid of current) {
    initial[txid] = transactionUtils.extendMempoolTransaction(cloneTx(store[txid]));
  }
  installWorkerTransportProbe();
  const tInit = performance.now();
  await memPool.$setMempool(initial);
  printWorkerTransport('initial build');
  console.log(`$setMempool (initial cluster build + first projection) ${(performance.now() - tInit).toFixed(0)} ms, clusters=${memPool.clusterMempool?.getClusterCount()}, txs=${memPool.clusterMempool?.getTxCount()}`);
  if (process.env.MICRO) {
    // where does classifyTransaction spend its time on ~22k txs with flags already set?
    const txs = Object.values(memPool.getMempool()).slice(0, 22000);
    for (let round = 0; round < 5; round++) {
      let t = performance.now();
      await Promise.all(txs.map(tx => Common.classifyTransaction(tx)));
      const classify = performance.now() - t;
      t = performance.now();
      await Promise.all(txs.map(tx => Common.getTransactionFlags(tx)));
      const flagsAsync = performance.now() - t;
      t = performance.now();
      for (const tx of txs) await Common.getTransactionFlags(tx);
      const flagsSeq = performance.now() - t;
      t = performance.now();
      for (const tx of txs) Common.stripTransaction(tx);
      const strip = performance.now() - t;
      t = performance.now();
      for (const tx of txs) { const f = BigInt(tx.flags as any); f.toString(); }
      const bigint = performance.now() - t;
      t = performance.now();
      await Promise.all(txs.map(async tx => tx));
      const promiseOnly = performance.now() - t;
      console.log(`micro round ${round}: classify(Promise.all)=${classify.toFixed(1)} getTransactionFlags(Promise.all)=${flagsAsync.toFixed(1)} getTransactionFlags(seq)=${flagsSeq.toFixed(1)} strip=${strip.toFixed(1)} bigintParse+toString=${bigint.toFixed(1)} emptyAsyncPromiseAll=${promiseOnly.toFixed(1)} flagsSetOn=${txs.filter(tx => tx.flags).length}`);
    }
    const cache = memPool.getMempool();
    const ids = Object.keys(cache);
    for (let round = 0; round < 5; round++) {
      let t = performance.now();
      Object.keys(cache).length;
      const keys = performance.now() - t;
      t = performance.now();
      const obj = {}; ids.forEach(id => obj[id] = true);
      const buildObj = performance.now() - t;
      t = performance.now();
      const set = new Set(ids);
      const buildSet = performance.now() - t;
      t = performance.now();
      let n = 0; for (const id in cache) { if (!obj[id]) n++; }
      const forInObj = performance.now() - t;
      t = performance.now();
      n = 0; for (const id in cache) { if (!set.has(id)) n++; }
      const forInSet = performance.now() - t;
      t = performance.now();
      ids.filter(id => !cache[id]);
      const filter = performance.now() - t;
      console.log(`diff round ${round}: Object.keys(cache)=${keys.toFixed(1)} buildObject=${buildObj.toFixed(1)} buildSet=${buildSet.toFixed(1)} forIn+obj=${forInObj.toFixed(1)} forIn+set=${forInSet.toFixed(1)} filterNew=${filter.toFixed(1)} n=${n}`);
    }
    process.exit(0);
  }
  // $updateMempool only marks the mempool in sync once sizes match
  (memPool as any).inSync = true;

  // instrumentation, installed after startup so it measures polls only
  wrap(Common, 'getTransactionFlags', 'updateMempool: getTransactionFlags (new txs)', { skipWhenInside: 'processClusterMempoolBlocks' });
  wrap(memPool, 'getNextCandidates', 'updateMempool: getNextCandidates');
  wrap(Common, 'stripTransaction', 'Common.stripTransaction (all callers)');
  wrap(websocketHandler, '$handleMempoolChange', '$handleMempoolChange (total)');
  wrap(mempoolBlocks, 'processClusterMempoolBlocks', 'processClusterMempoolBlocks');
  wrap(mempoolBlocks, 'dataToMempoolBlocks', 'processClusterMempoolBlocks: dataToMempoolBlocks (fee stats + classify)');
  wrap(mempoolBlocks, 'calculateMempoolDeltas', 'processClusterMempoolBlocks: calculateMempoolDeltas');
  wrap(mempoolBlocks, 'updateAccelerationPositions', 'processClusterMempoolBlocks: updateAccelerationPositions');
  wrap(mempoolBlocks, '$rustUpdateBlockTemplates', '$rustUpdateBlockTemplates');
  wrap(mempoolBlocks, '$updateBlockTemplates', '$updateBlockTemplates');
  wrap(Common, 'calcEffectiveFeeStatistics', 'dataToMempoolBlocks: calcEffectiveFeeStatistics');
  wrap(Common, 'findRbfTransactions', 'handleMempoolChange: findRbfTransactions');
  wrap(memPool, 'handleRbfTransactions', 'handleMempoolChange: handleRbfTransactions');
  wrap(memPool, 'removeFromSpendMap', 'handleMempoolChange: removeFromSpendMap');
  wrap(memPool, 'addToSpendMap', 'handleMempoolChange: addToSpendMap');
  wrap(websocketHandler, 'makeAddressCache', 'handleMempoolChange: makeAddressCache');
  wrap(websocketHandler, 'updateSocketDataFields', 'handleMempoolChange: updateSocketDataFields');
  wrap(websocketHandler, 'serializeResponse', 'handleMempoolChange: serializeResponse (per client)');
  memPool.setAsyncMempoolChangedCallback(websocketHandler.$handleMempoolChange.bind(websocketHandler));

  function wrapCluster(): void {
    const cm: any = memPool.clusterMempool;
    if (cm && !cm.__wrapped) {
      wrap(cm, 'applyMempoolChange', 'updateMempool: clusterMempool.applyMempoolChange');
      wrap(cm, 'processRemovals', 'applyMempoolChange: processRemovals');
      wrap(cm, 'splitDisconnectedClusters', 'applyMempoolChange: splitDisconnectedClusters');
      wrap(cm, 'processAdditions', 'applyMempoolChange: processAdditions');
      wrap(cm, 'relinearizeDirtyClusters', 'applyMempoolChange: relinearizeDirtyClusters');
      wrap(cm, 'getBlocks', 'handleMempoolChange: clusterMempool.getBlocks');
      cm.__wrapped = true;
    }
  }
  wrapCluster();

  let gcMs = 0;
  let gcMaxMs = 0;
  let gcMajorMs = 0;
  const gcObserver = new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      gcMs += e.duration;
      gcMaxMs = Math.max(gcMaxMs, e.duration);
      // detail.kind 4 = major (mark-sweep-compact) in perf_hooks constants
      if ((e as any).detail?.kind === 4) gcMajorMs += e.duration;
    }
  });
  gcObserver.observe({ entryTypes: ['gc'] });

  // the same operations $updateMempool runs inline over the full txid list, timed on their own
  function benchDiffLoop(txids: string[]): number {
    const t = performance.now();
    const cache = memPool.getMempool();
    const size = Object.keys(cache).length;
    const transactionsObject = {};
    txids.forEach((txId) => transactionsObject[txId] = true);
    let deleted = 0;
    for (const tx in cache) {
      if (!transactionsObject[tx]) deleted++;
    }
    txids.filter(txid => !cache[txid]);
    return performance.now() - t + (size + deleted) * 0;
  }

  const histogram = monitorEventLoopDelay({ resolution: 1 });
  histogram.enable();

  // longest contiguous stall per poll, sampled with a 1 ms timer
  let lastTick = performance.now();
  let maxGap = 0;
  let gapsOver50 = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    const gap = now - lastTick;
    if (gap > maxGap) maxGap = gap;
    if (gap > 50) gapsOver50 += gap;
    lastTick = now;
  }, 1);

  const results: any[] = [];
  for (let poll = 1; poll <= POLLS; poll++) {
    const isBlock = BLOCK_EVERY > 0 && poll % BLOCK_EVERY === 0;
    // removals
    let removed: string[] = [];
    if (isBlock) {
      const block0 = mempoolBlocks.getMempoolBlocksWithTransactions()[0];
      removed = block0 ? block0.transactionIds.filter(id => current.has(id)) : [];
      for (const id of removed) current.delete(id);
    }
    removed = removed.concat(pickLeaves(CHURN));
    // additions: everything held out earlier comes back
    const toAdd = heldOut.splice(0, heldOut.length);
    for (const id of toAdd) current.add(id);
    // removed txs come back in a later poll (block txs do not)
    heldOut.push(...removed.slice(isBlock ? removed.length - CHURN : 0));

    const txids = Array.from(current);
    const diffLoopMs = benchDiffLoop(txids);

    // let the timer settle, then measure one poll
    await new Promise(r => setTimeout(r, 30));
    buckets = {};
    stringifyMs = 0; stringifyBytes = 0; sentBytes = 0;
    histogram.reset();
    gcMs = 0;
    gcMaxMs = 0;
    gcMajorMs = 0;
    maxGap = 0; gapsOver50 = 0; lastTick = performance.now();
    const elu0 = performance.eventLoopUtilization();
    const tStart = performance.now();
    await memPool.$updateMempool(txids, null, [], -1, config.MEMPOOL.POLL_RATE_MS);
    const wall = performance.now() - tStart;
    await new Promise(r => setTimeout(r, 5)); // let the ticker observe the last gap
    const elu = performance.eventLoopUtilization(elu0);
    wrapCluster();

    const total = buckets['$handleMempoolChange (total)']?.ms || 0;
    const topLevel = Object.entries(buckets).filter(([k]) => k.startsWith('updateMempool:') || k.startsWith('harness:') || k === '$handleMempoolChange (total)')
      .reduce((a, [, v]) => a + v.ms, 0);
    add('updateMempool: rest (diff loop over all txids, bookkeeping)', wall - topLevel);
    add('bench: diff loop over all txids, outside the poll', diffLoopMs);
    add('gc pauses during the poll', gcMs);
    const row = {
      poll, block: isBlock, added: toAdd.length, removed: removed.length, mempool: txids.length,
      wallMs: +wall.toFixed(1),
      activeMs: +(elu.active).toFixed(1),
      maxStallMs: +maxGap.toFixed(1),
      eldMaxMs: +(histogram.max / 1e6).toFixed(1),
      stringifyMs: +stringifyMs.toFixed(1), stringifyKB: Math.round(stringifyBytes / 1024), sentKB: Math.round(sentBytes / 1024),
      steps: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, { ms: +v.ms.toFixed(1), calls: v.calls }])),
      handleMempoolChangeMs: +total.toFixed(1),
    };
    if (process.env.DIGEST) {
      // everything a poll produces that leaves the process or is read later: projected blocks,
      // deltas, websocket payloads, and the per-tx fields the poll writes
      const cache = memPool.getMempool();
      const perTx = Object.keys(cache).sort().map(id => {
        const tx = cache[id];
        return [id, tx.flags, tx.effectiveFeePerVsize, tx.clusterId, tx.chunkIndex, tx.cpfpDirty, tx.cpfpChecked,
          tx.ancestors, tx.descendants, tx.position, tx.acceleration];
      });
      const state = origStringify({
        blocks: mempoolBlocks.getMempoolBlocksWithTransactions(),
        deltas: mempoolBlocks.getMempoolBlockDeltas(),
        // vBytesPerSecond and loadingIndicators depend on wall-clock time, not on the mempool
        socketData: Object.fromEntries(Object.entries((websocketHandler as any).socketData)
          .filter(([k]) => k !== 'vBytesPerSecond' && k !== 'loadingIndicators')),
        latest: memPool.getLatestTransactions(),
        // deletion order reaches the websocket deltas and rbf bookkeeping
        recentlyDeleted: ((memPool as any).recentlyDeleted as MempoolTransactionExtended[][]).map(list => list.map(tx => tx.txid)),
        cacheOrder: Object.keys(cache),
        perTx,
      });
      row['digest'] = createHash('sha256').update(state).digest('hex');
      const keySet: Set<string> | undefined = (memPool as any).mempoolCacheKeys;
      if (keySet) {
        const keys = Object.keys(cache);
        const inStep = keys.length === keySet.size && Array.from(keySet).every((k, i) => k === keys[i]);
        console.log(`mempoolCacheKeys in step with the cache after poll ${poll}: ${inStep}`);
      }
      console.log(`digest poll ${poll}: ${row['digest']}`);
    }
    results.push(row);
    printWorkerTransport(`poll ${poll}${isBlock ? ' BLOCK' : ''}`);
    console.log(`poll ${poll}${isBlock ? ' BLOCK' : ''}: gc=${gcMs.toFixed(1)} gcMax=${gcMaxMs.toFixed(1)} gcMajor=${gcMajorMs.toFixed(1)} +${row.added} -${row.removed} wall=${row.wallMs} active=${row.activeMs} maxStall=${row.maxStallMs} applyChange=${buckets['updateMempool: clusterMempool.applyMempoolChange']?.ms.toFixed(1)} getBlocks=${buckets['handleMempoolChange: clusterMempool.getBlocks']?.ms.toFixed(1)} processCM=${buckets['processClusterMempoolBlocks']?.ms.toFixed(1)} handle=${total.toFixed(1)} stringify=${row.stringifyMs}`);
  }
  clearInterval(ticker);
  histogram.disable();

  // the machine this runs on is shared, so medians next to means and maxima
  function median(vals: number[]): number {
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return +(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2).toFixed(1);
  }
  // summary over non-block polls and block polls
  function summarise(rows: any[]): any {
    if (!rows.length) return null;
    const keys = new Set<string>();
    rows.forEach(r => Object.keys(r.steps).forEach(k => keys.add(k)));
    const steps: any = {};
    for (const k of keys) {
      const vals = rows.map(r => r.steps[k]?.ms || 0);
      steps[k] = { mean: +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1), median: median(vals), max: +Math.max(...vals).toFixed(1) };
    }
    const f = (key: string) => {
      const vals = rows.map(r => r[key]);
      return { mean: +(vals.reduce((a: number, b: number) => a + b, 0) / vals.length).toFixed(1), median: median(vals), max: +Math.max(...vals).toFixed(1) };
    };
    return { polls: rows.length, wallMs: f('wallMs'), activeMs: f('activeMs'), maxStallMs: f('maxStallMs'), stringifyMs: f('stringifyMs'), steps };
  }
  // the first poll warms up JIT and the delta baseline
  const steady = results.filter(r => !r.block && r.poll > 1);
  const blocks = results.filter(r => r.block);
  const summary = { churn: CHURN, clients: CLIENTS, steady: summarise(steady), block: summarise(blocks) };
  console.log(origStringify(summary, null, 2));
  if (OUT) {
    fs.writeFileSync(OUT, origStringify({ summary, results }, null, 2));
  }
  if (process.env.MEMORY) {
    console.log(origStringify({ memory: await measureMemory() }, null, 2));
  }
  memPool.destroy();
  process.exit(0);
}

/**
 * Heap of the main thread and, if the cluster mempool runs in its worker, of the worker, after a
 * full GC in each (run node with --expose-gc; the worker's GC comes from a heap snapshot). RSS is per process and includes the worker.
 */
async function measureMemory(): Promise<object> {
  const v8 = require('v8');
  const gc = (global as any).gc;
  if (!gc) {
    throw new Error('MEMORY=1 needs node --expose-gc');
  }
  gc();
  gc();
  const mb = (n: number) => +(n / 1048576).toFixed(1);
  const usage = process.memoryUsage();
  const heap = v8.getHeapStatistics();
  const result: any = {
    rssMb: mb(usage.rss),
    mainHeapUsedMb: mb(heap.used_heap_size),
    mainExternalMb: mb(usage.external),
    mainArrayBuffersMb: mb(usage.arrayBuffers),
  };
  let client: any = null;
  try {
    client = require('../src/cluster-mempool/ordpool-cluster-mempool-client').OrdpoolClusterMempoolClient;
  } catch (e) {
    // no worker in this code version
  }
  const worker = client?.worker;
  if (worker) {
    // a heap snapshot runs a full GC in the worker; the snapshot itself is drained and dropped
    await client.queue;
    const snapshot = await worker.getHeapSnapshot();
    for await (const _chunk of snapshot) { /* drain */ }
    const wheap = await worker.getHeapStatistics();
    result.workerHeapUsedMb = mb(wheap.used_heap_size);
    result.workerExternalMb = mb(wheap.external_memory);
  }
  return result;
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
