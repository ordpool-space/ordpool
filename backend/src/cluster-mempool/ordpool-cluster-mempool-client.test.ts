import * as path from 'path';
import { ClusterMempool, MempoolDiff } from './cluster-mempool';
import { OrdpoolClusterMempoolClient } from './ordpool-cluster-mempool-client';
import { seededRandom, setLinearizeRandom } from './linearize';
import { MempoolTransactionExtended } from '../mempool.interfaces';
import logger from '../logger';

/**
 * Contract: the worker (OrdpoolClusterMempoolClient) gives byte-identical answers to the
 * in-thread ClusterMempool on the same mempool and the same sequence of changes:
 * projected blocks, everything written back onto the transactions, the cluster of
 * every tx as /api/v1/cpfp serves it, and the counts.
 *
 * The mempool is generated with the shape of the production mempool snapshot of
 * 2026-12-12 (87,578 txs, Bitcoin Core getrawmempool): about three quarters of the
 * clusters are single txs, most of the rest are chains of 6 to 25 (one parent, one
 * child), a few are 2-5 tx clusters with fan-in and fan-out, the largest has 47.
 * Weights are scaled up so that a few thousand txs fill more than the 8 projected
 * blocks, and a few txs carry enough sigops to hit the block sigop limit.
 * No snapshot data is committed.
 */

const BLOCKS = 8;

let seed = 21;
function random(): number {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
function int(min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

let txCounter = 0;
function newTxid(): string {
  txCounter++;
  return (txCounter.toString(16).padStart(8, '0') + Math.floor(random() * 0xffffffff).toString(16).padStart(8, '0')).repeat(4);
}

interface GenTx {
  txid: string;
  parents: { txid: string; vout: number }[];
  voutCount: number;
  fee: number;
  weight: number;
  sigops: number;
}

function makeMempoolTx(g: GenTx): MempoolTransactionExtended {
  const vin = g.parents.length
    ? g.parents.map(p => ({ txid: p.txid, vout: p.vout, is_coinbase: false, scriptsig: '', scriptsig_asm: '', sequence: 0xfffffffd, prevout: null }))
    : [{ txid: 'ff'.repeat(32), vout: int(0, 5), is_coinbase: false, scriptsig: '', scriptsig_asm: '', sequence: 0xfffffffd, prevout: null }];
  return {
    txid: g.txid,
    version: 2,
    locktime: 0,
    vin,
    vout: Array.from({ length: g.voutCount }, () => ({ scriptpubkey: '', scriptpubkey_type: 'v0_p2wpkh', value: 1000 })),
    size: g.weight / 4,
    weight: g.weight,
    fee: g.fee,
    sigops: g.sigops,
    order: parseInt(g.txid.slice(0, 8), 16),
    vsize: g.weight / 4,
    adjustedVsize: g.weight / 4,
    feePerVsize: g.fee / (g.weight / 4),
    adjustedFeePerVsize: g.fee / (g.weight / 4),
    effectiveFeePerVsize: g.fee / (g.weight / 4),
    status: { confirmed: false },
    firstSeen: 1797000000,
  } as unknown as MempoolTransactionExtended;
}

function genTx(parents: { txid: string; vout: number }[], children: number): GenTx {
  const weight = int(2000, 60000);
  const feerate = random() < 0.1 ? int(50, 400) : int(1, 30);
  return {
    txid: newTxid(),
    parents,
    voutCount: Math.max(1, children + int(0, 2)),
    fee: Math.round(feerate * weight / 4 / 10),
    weight,
    sigops: random() < 0.01 ? int(2000, 8000) : int(0, 20),
  };
}

/** A cluster in the snapshot's shapes, parents before children. */
function genCluster(): GenTx[] {
  const r = random();
  if (r < 0.75) {
    return [genTx([], 0)];
  }
  if (r < 0.95) {
    // chain: one parent, one child
    const length = int(6, 25);
    const chain: GenTx[] = [genTx([], 1)];
    for (let i = 1; i < length; i++) {
      chain.push(genTx([{ txid: chain[i - 1].txid, vout: 0 }], 1));
    }
    return chain;
  }
  if (r < 0.995) {
    // 2-5 txs with fan-out and fan-in
    const root = genTx([], 3);
    const a = genTx([{ txid: root.txid, vout: 0 }], 1);
    const b = genTx([{ txid: root.txid, vout: 1 }], 1);
    const txs = [root, a, b];
    if (random() < 0.5) {
      txs.push(genTx([{ txid: a.txid, vout: 0 }, { txid: b.txid, vout: 0 }], 0));
    }
    return txs;
  }
  // a large cluster: a chain with side branches, up to 47 txs
  const txs: GenTx[] = [genTx([], 3)];
  const size = int(26, 47);
  while (txs.length < size) {
    const parent = txs[int(Math.max(0, txs.length - 4), txs.length - 1)];
    const used = txs.filter(t => t.parents.some(p => p.txid === parent.txid)).length;
    if (used < parent.voutCount) {
      txs.push(genTx([{ txid: parent.txid, vout: used }], 2));
    } else {
      txs.push(genTx([{ txid: txs[txs.length - 1].txid, vout: 0 }], 2));
    }
  }
  return txs;
}

/** The same mempool twice, as independent objects. */
function twoMempools(txs: GenTx[]): [{ [txid: string]: MempoolTransactionExtended }, { [txid: string]: MempoolTransactionExtended }] {
  const a = {};
  const b = {};
  for (const g of txs) {
    a[g.txid] = makeMempoolTx(g);
    b[g.txid] = makeMempoolTx(g);
  }
  return [a, b];
}

function state(mempool: { [txid: string]: MempoolTransactionExtended }, cm: { getBlocks(n: number): unknown; getClusterForApi(txid: string): unknown; getClusterCount(): number; getTxCount(): number }): string {
  const txids = Object.keys(mempool).sort();
  return JSON.stringify({
    blocks: cm.getBlocks(BLOCKS),
    txs: txids.map(id => {
      const tx = mempool[id];
      return [id, tx.effectiveFeePerVsize, tx.clusterId, tx.chunkIndex, tx.cpfpDirty, tx.cpfpChecked, tx.ancestors, tx.descendants];
    }),
    clusters: txids.map(id => cm.getClusterForApi(id)),
    counts: [cm.getClusterCount(), cm.getTxCount()],
  });
}

describe('cluster mempool worker: byte-identical to the in-thread ClusterMempool', () => {
  jest.setTimeout(120_000);

  // The linearization breaks ties at random. Where several optimal linearizations exist, two
  // unseeded runs can place txs at a block boundary differently, so the worker and the in-thread
  // ClusterMempool it is compared with draw the same seeded sequence: the worker from every
  // build, the in-thread one from its construction.
  const LINEARIZE_SEED = 21;
  function seededClusterMempool(mempool: { [txid: string]: MempoolTransactionExtended }, accelerations: { [txid: string]: { feeDelta: number } } = {}): ClusterMempool {
    setLinearizeRandom(seededRandom(LINEARIZE_SEED));
    return new ClusterMempool(mempool, accelerations);
  }
  beforeEach(() => { OrdpoolClusterMempoolClient.linearizeSeed = LINEARIZE_SEED; });
  afterEach(() => {
    OrdpoolClusterMempoolClient.linearizeSeed = null;
    setLinearizeRandom(Math.random);
  });

  beforeAll(() => {
    // the worker loads config.ts itself, outside jest's module mocks
    process.env.MEMPOOL_CONFIG_FILE = path.resolve(__dirname, '../../mempool-config.test.json');
  });
  afterAll(async () => {
    await OrdpoolClusterMempoolClient.$terminate();
  });

  it('build, then 40 changes: additions, removals, merges, splits, blocks, accelerations', async () => {
    const all: GenTx[] = [];
    while (all.length < 4000) {
      all.push(...genCluster());
    }
    // hold back some clusters and some single txs inside clusters, to add later
    const heldBack = new Set<string>();
    for (const g of all) {
      if (random() < 0.08) {
        heldBack.add(g.txid);
      }
    }
    const [memA, memB] = twoMempools(all.filter(g => !heldBack.has(g.txid)));
    const byTxid = new Map(all.map(g => [g.txid, g]));

    let accelerations: { [txid: string]: { feeDelta: number } } = {};
    const inThread = seededClusterMempool(memA, accelerations);
    const worker = new OrdpoolClusterMempoolClient(memB, accelerations, BLOCKS);
    await worker.$ready();
    // ClusterMempool computes blocks on request, the worker after every change
    expect(state(memB, worker)).toBe(state(memA, inThread));
    expect(inThread.getBlocks(BLOCKS).length).toBe(BLOCKS);

    for (let step = 0; step < 40; step++) {
      const isBlock = step % 10 === 9;
      const present = Object.keys(memA);
      let removedIds: string[];
      if (isBlock) {
        // a block: the first projected block, removed the way blocks.ts does (cluster first, cache after)
        removedIds = inThread.getBlocks(BLOCKS)[0].txids.slice();
      } else {
        removedIds = present.filter(() => random() < 0.02);
      }
      const addable = Array.from(heldBack).filter(() => random() < 0.5);
      for (const id of addable) {
        heldBack.delete(id);
      }
      for (const id of removedIds) {
        if (!isBlock) {
          heldBack.add(id);
        }
      }

      // accelerations change on some steps
      if (step % 7 === 3) {
        accelerations = {};
        for (const id of present.filter(() => random() < 0.003)) {
          accelerations[id] = { feeDelta: int(1000, 500000) };
        }
      }

      const apply = async (mem: { [txid: string]: MempoolTransactionExtended }, cm: { applyMempoolChange(d: MempoolDiff): unknown }): Promise<void> => {
        const removed = removedIds.map(id => mem[id]);
        const added = addable.map(id => makeMempoolTx(byTxid.get(id) as GenTx));
        if (!isBlock) {
          for (const id of removedIds) {
            delete mem[id];
          }
        }
        for (const tx of added) {
          mem[tx.txid] = tx;
        }
        await cm.applyMempoolChange({ added, removed, accelerations });
        if (isBlock) {
          for (const id of removedIds) {
            delete mem[id];
          }
        }
      };
      await apply(memA, inThread);
      await apply(memB, worker);
      expect(state(memB, worker)).toBe(state(memA, inThread));
      // the worker's copy holds exactly the mempool, no removed tx left behind
      expect(worker.getMirrorTxCount()).toBe(Object.keys(memB).length);
    }
  });

  // mempool.ts and blocks.ts delete removed txs from the mempool object only after the worker has
  // answered. Until then a reader (/api/v1/cpfp) gets the cluster those txs were in.
  it('answers for removed txs with their cluster until the worker has answered', async () => {
    let chain: GenTx[] = [];
    while (chain.length < 3) {
      chain = genCluster();
    }
    const [, memB] = twoMempools(chain);
    const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
    await worker.$ready();
    const leaf = chain.find(g => !chain.some(other => other.parents.some(input => input.txid === g.txid)));
    const before = worker.getClusterForApi(leaf.txid);
    expect(before).not.toBeNull();
    // The worker's reply is held until the check below, so the check runs while the change is
    // in flight however fast or slow the worker answers.
    const request = (worker as any).request.bind(worker);
    let replied = false;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    (worker as any).request = (message: object) => request(message).then(async (reply: unknown) => { replied = true; await held; return reply; });
    const pending = worker.applyMempoolChange({ added: [], removed: [memB[leaf.txid]], accelerations: {} });
    while (!replied) { await new Promise(resolve => setImmediate(resolve)); }
    expect(worker.getClusterForApi(leaf.txid)).toEqual(before);
    release();
    await pending;
    delete memB[leaf.txid];
    expect(worker.getClusterForApi(leaf.txid)).toBeNull();
  });

  it('a worker failure inside a change rebuilds and applies the change once more', async () => {
    const all: GenTx[] = [];
    while (all.length < 1500) {
      all.push(...genCluster());
    }
    const [memA, memB] = twoMempools(all);
    const inThread = new ClusterMempool(memA, {});
    const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
    await worker.$ready();
    // the next request crashes the worker thread
    const request = (worker as any).request.bind(worker);
    let crashed = false;
    (worker as any).request = (message: { type: string }) => {
      if (!crashed) {
        crashed = true;
        return request({ type: 'crash' });
      }
      return request(message);
    };
    const lastTx = all[all.length - 1].txid;
    // the rebuild reads the mempool object as the callers leave it during the round trip: the
    // removed tx is still in it. The oracle is an in-thread build of that state plus the same change.
    const oracleMempool = Object.fromEntries(Object.entries(memB).map(([k, v]) => [k, structuredClone(v)]));
    const oracle = seededClusterMempool(oracleMempool);
    oracle.applyMempoolChange({ added: [], removed: [oracleMempool[lastTx]], accelerations: {} });
    delete oracleMempool[lastTx];
    inThread.applyMempoolChange({ added: [], removed: [memA[lastTx]], accelerations: {} });
    delete memA[lastTx];
    await worker.applyMempoolChange({ added: [], removed: [memB[lastTx]], accelerations: {} });
    delete memB[lastTx];
    expect(crashed).toBe(true);
    expect(JSON.stringify(worker.getBlocks(BLOCKS))).toBe(JSON.stringify(oracle.getBlocks(BLOCKS)));
    expect(JSON.stringify(memB)).toBe(JSON.stringify(oracleMempool));
    expect(worker.getTxCount()).toBe(inThread.getTxCount());
  });

  // The worker runs with its own old-generation limit (resourceLimits). A worker that reaches it
  // ends with ERR_WORKER_OUT_OF_MEMORY; the change rebuilds a worker and still answers correctly.
  describe('worker heap limit', () => {
    // Below what loading the worker module needs, so the worker reaches it for real while starting.
    // Tried on Node 24.16: 4 MB ends with ERR_WORKER_OUT_OF_MEMORY on every run, while some other
    // small limits (2, 8, 12, 32 MB) abort the whole process with a fatal V8 OOM instead.
    const OOM_LIMIT_MB = 4;
    const defaultLimit = OrdpoolClusterMempoolClient.maxOldGenerationSizeMb;
    afterEach(() => {
      OrdpoolClusterMempoolClient.maxOldGenerationSizeMb = defaultLimit;
    });

    function setup(): { all: GenTx[]; memA: { [txid: string]: MempoolTransactionExtended }; memB: { [txid: string]: MempoolTransactionExtended } } {
      const all: GenTx[] = [];
      while (all.length < 1500) {
        all.push(...genCluster());
      }
      const [memA, memB] = twoMempools(all);
      return { all, memA, memB };
    }

    it('limits the worker heap to 1024 MB', () => {
      expect(defaultLimit).toBe(1024);
    });

    it('an out-of-memory worker is replaced and the change still gives the in-thread result', async () => {
      const { all, memA, memB } = setup();
      const inThread = seededClusterMempool(memA);
      const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
      await worker.$ready();
      await OrdpoolClusterMempoolClient.$terminate();
      // the next worker gets the tiny limit, the one after it the default again
      let created = 0;
      Object.defineProperty(OrdpoolClusterMempoolClient, 'maxOldGenerationSizeMb', {
        configurable: true,
        get: () => (created++ === 0 ? OOM_LIMIT_MB : defaultLimit),
        set: () => undefined,
      });
      (logger.err as jest.Mock).mockClear();
      try {
        const lastTx = all[all.length - 1].txid;
        inThread.applyMempoolChange({ added: [], removed: [memA[lastTx]], accelerations: {} });
        delete memA[lastTx];
        await worker.applyMempoolChange({ added: [], removed: [memB[lastTx]], accelerations: {} });
        delete memB[lastTx];
      } finally {
        delete (OrdpoolClusterMempoolClient as any).maxOldGenerationSizeMb;
        OrdpoolClusterMempoolClient.maxOldGenerationSizeMb = defaultLimit;
      }
      expect(created).toBe(2);
      expect((logger.err as jest.Mock).mock.calls.map(c => c[0])).toEqual([
        expect.stringMatching(/^cluster mempool worker ran out of memory at its limit of maxOldGenerationSizeMb 4, /),
      ]);
      expect(JSON.stringify(worker.getBlocks(BLOCKS))).toBe(JSON.stringify(inThread.getBlocks(BLOCKS)));
      expect(worker.getTxCount()).toBe(inThread.getTxCount());
    });

    it('a second out-of-memory worker rejects the change, and the next change recovers', async () => {
      const { all, memA, memB } = setup();
      const inThread = new ClusterMempool(memA, {});
      const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
      await worker.$ready();
      await OrdpoolClusterMempoolClient.$terminate();
      OrdpoolClusterMempoolClient.maxOldGenerationSizeMb = OOM_LIMIT_MB;
      (logger.err as jest.Mock).mockClear();
      const lastTx = all[all.length - 1].txid;
      await expect(worker.applyMempoolChange({ added: [], removed: [memB[lastTx]], accelerations: {} }))
        .rejects.toMatchObject({ code: 'ERR_WORKER_OUT_OF_MEMORY' });
      expect((logger.err as jest.Mock).mock.calls.length).toBe(2);
      // the main thread carries on: with the default limit the next change rebuilds and catches up
      OrdpoolClusterMempoolClient.maxOldGenerationSizeMb = defaultLimit;
      inThread.applyMempoolChange({ added: [], removed: [memA[lastTx]], accelerations: {} });
      delete memA[lastTx];
      const oracleMempool = Object.fromEntries(Object.entries(memB).map(([k, v]) => [k, structuredClone(v)]));
      const oracle = seededClusterMempool(oracleMempool);
      oracle.applyMempoolChange({ added: [], removed: [oracleMempool[lastTx]], accelerations: {} });
      await worker.applyMempoolChange({ added: [], removed: [memB[lastTx]], accelerations: {} });
      delete memB[lastTx];
      expect(JSON.stringify(worker.getBlocks(BLOCKS))).toBe(JSON.stringify(oracle.getBlocks(BLOCKS)));
      expect(worker.getTxCount()).toBe(inThread.getTxCount());
    });
  });

  // A failed worker reports 'error' and later 'exit'; the next request may already run on its
  // replacement by then. The old worker's late events must not drop the replacement.
  it("a replaced worker's late exit or error leaves the new worker in place", async () => {
    const statics = OrdpoolClusterMempoolClient as unknown as { worker: unknown; getWorker(): import('worker_threads').Worker };
    const old = statics.getWorker();
    statics.worker = null; // what the old worker's 'error' does first
    const replacement = statics.getWorker();
    expect(replacement).not.toBe(old);
    old.emit('exit', 1);
    old.emit('error', new Error('late error of the old worker'));
    expect(statics.worker === replacement ? 'replacement in place' : `worker is ${statics.worker === null ? 'null' : 'another'}`).toBe('replacement in place');
    await old.terminate();
    await OrdpoolClusterMempoolClient.$terminate();
  });

  it('a failed worker is rebuilt from the mempool on the next change', async () => {
    const all: GenTx[] = [];
    while (all.length < 1500) {
      all.push(...genCluster());
    }
    const [, memB] = twoMempools(all);
    const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
    await worker.$ready();

    await OrdpoolClusterMempoolClient.$terminate();
    const lastTx = all[all.length - 1].txid;
    const lost = memB[lastTx];
    delete memB[lastTx];
    // the in-flight request fails only if a worker dies under it; the next one starts a new worker
    await worker.applyMempoolChange({ added: [], removed: [lost], accelerations: {} });

    const [memA] = twoMempools(all.filter(g => g.txid !== lastTx));
    const fresh = seededClusterMempool(memA);
    expect(JSON.stringify(worker.getBlocks(BLOCKS))).toBe(JSON.stringify(fresh.getBlocks(BLOCKS)));
    expect(worker.getTxCount()).toBe(all.length - 1);
  });
});

// The seed reaches the worker: on a mempool whose blocks depend on the tie-breaks (six different
// block sets over the seeds 1 to 40, found with this generator at seed 3007 and 3000 txs), the
// worker seeded with each of six seeds gives exactly the in-thread blocks of that seed, and the
// six in-thread block sets differ from each other.
describe('cluster mempool worker: the linearization seed reaches the worker', () => {
  jest.setTimeout(120_000);
  const SEEDS_WITH_DIFFERENT_BLOCKS = [1, 2, 11, 17, 18, 24];
  afterEach(() => {
    OrdpoolClusterMempoolClient.linearizeSeed = null;
    setLinearizeRandom(Math.random);
  });
  afterAll(async () => {
    await OrdpoolClusterMempoolClient.$terminate();
  });

  it('the same seed gives the in-thread blocks, different seeds give different blocks', async () => {
    const saved = seed;
    seed = 3007;
    const all: GenTx[] = [];
    while (all.length < 3000) {
      all.push(...genCluster());
    }
    seed = saved;
    const inThreadBlocks: string[] = [];
    for (const s of SEEDS_WITH_DIFFERENT_BLOCKS) {
      const [memA, memB] = twoMempools(all);
      setLinearizeRandom(seededRandom(s));
      inThreadBlocks.push(JSON.stringify(new ClusterMempool(memA, {}).getBlocks(BLOCKS)));
      OrdpoolClusterMempoolClient.linearizeSeed = s;
      const worker = new OrdpoolClusterMempoolClient(memB, {}, BLOCKS);
      await worker.$ready();
      expect([s, JSON.stringify(worker.getBlocks(BLOCKS)) === inThreadBlocks[inThreadBlocks.length - 1]]).toEqual([s, true]);
    }
    expect(new Set(inThreadBlocks).size).toBe(SEEDS_WITH_DIFFERENT_BLOCKS.length);
  });
});
