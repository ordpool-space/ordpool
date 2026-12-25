import { DigitalArtifactAnalyserService, OrdpoolTransactionFlags } from 'ordpool-parser';
import { brotliCompressSync, gzipSync } from 'zlib';

import { Common } from '../api/common';
import { TransactionExtended, TransactionFlags } from '../mempool.interfaces';

// Integration tests for the deep-wired async pattern: Common.getTransactionFlags
// awaits ordpool-parser inline. These tests verify the BACKEND consumer side —
// the parser's artifact detection is covered by ordpool-parser's own real-data
// tests. Here we mock the parser to control its return value and prove that:
//   1. getTransactionFlags awaits the parser and ORs its result into the flags
//   2. classifyTransaction / classifyTransactions propagate that all the way to TransactionClassified
//   3. parser failures don't crash the pipeline (logged + skipped)

function createMockTx(overrides: Partial<TransactionExtended> = {}): TransactionExtended {
  return {
    txid: 'test-tx',
    version: 2,
    locktime: 0,
    fee: 1000,
    weight: 400,
    size: 200,
    vin: [{ is_coinbase: false, scriptsig: '', witness: [''], prevout: { scriptpubkey: '', scriptpubkey_type: 'v0_p2wpkh', value: 10000 } }],
    vout: [{ scriptpubkey: '', scriptpubkey_type: 'v0_p2wpkh', value: 9000 }],
    status: { confirmed: true, block_height: 840000 },
    vsize: 100,
    feePerVsize: 10,
    effectiveFeePerVsize: 10,
    sigops: 1,
    ...overrides,
  } as unknown as TransactionExtended;
}

describe('Common.getTransactionFlags — async parser integration', () => {

  let parseSpy: jest.SpyInstance;

  beforeEach(() => {
    parseSpy = jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransaction');
  });

  afterEach(() => {
    parseSpy.mockRestore();
  });

  it('awaits the parser and ORs ordpool flags into the result', async () => {
    const ordpool = OrdpoolTransactionFlags.ordpool_cat21 | OrdpoolTransactionFlags.ordpool_cat21_mint;
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags | ordpool);

    const result = await Common.getTransactionFlags(createMockTx(), 840000);
    const resultBigInt = BigInt(result);

    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_cat21).toBe(OrdpoolTransactionFlags.ordpool_cat21);
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_cat21_mint).toBe(OrdpoolTransactionFlags.ordpool_cat21_mint);
  });

  it('skips the parser on the early-return path so we don\'t re-parse a tx whose flags are baked in', async () => {
    const ordpool = OrdpoolTransactionFlags.ordpool_rune | OrdpoolTransactionFlags.ordpool_rune_etch;
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags | ordpool);

    const tx = createMockTx();
    // First call: tx.flags is undefined → full classification + parser runs once.
    tx.flags = await Common.getTransactionFlags(tx, 840000);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(BigInt(tx.flags) & OrdpoolTransactionFlags.ordpool_rune).toBe(OrdpoolTransactionFlags.ordpool_rune);

    // Second call: tx.flags is set → early-return; parser is NOT called again.
    // Ordpool bits stay because they're already baked into tx.flags from the first call.
    const second = await Common.getTransactionFlags(tx, 840000);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(BigInt(second) & OrdpoolTransactionFlags.ordpool_rune).toBe(OrdpoolTransactionFlags.ordpool_rune);
    expect(BigInt(second) & OrdpoolTransactionFlags.ordpool_rune_etch).toBe(OrdpoolTransactionFlags.ordpool_rune_etch);
  });

  it('returns upstream-only flags when the parser sees no artifacts', async () => {
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags);

    const result = await Common.getTransactionFlags(createMockTx(), 840000);
    const resultBigInt = BigInt(result);

    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_cat21).toBe(0n);
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_inscription).toBe(0n);
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_rune).toBe(0n);
    // Upstream flags still computed (mock tx is v2 with v0_p2wpkh prevout)
    expect(resultBigInt & TransactionFlags.v2).toBe(TransactionFlags.v2);
  });

  it('does not corrupt the result when the parser sets every ordpool flag', async () => {
    let allOrdpool = 0n;
    for (const key of Object.keys(OrdpoolTransactionFlags)) {
      allOrdpool |= OrdpoolTransactionFlags[key];
    }
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags | allOrdpool);

    const result = await Common.getTransactionFlags(createMockTx(), 840000);
    const resultBigInt = BigInt(result);

    // ALL ordpool flags should be readable on the round-tripped value
    for (const key of Object.keys(OrdpoolTransactionFlags)) {
      expect(resultBigInt & OrdpoolTransactionFlags[key]).toBe(OrdpoolTransactionFlags[key]);
    }
    expect(typeof result).toBe('string');
    expect(result).toMatch(/^\d+$/); // decimal-string bigint, losslessly BigInt-parseable
  });

  it('continues when the parser throws (no crash, no flags set)', async () => {
    parseSpy.mockImplementation(async () => { throw new Error('boom'); });

    const result = await Common.getTransactionFlags(createMockTx(), 840000);
    const resultBigInt = BigInt(result);

    // The parser threw; getTransactionFlags caught + logged; the upstream-only
    // flags still come back valid (no NaN, no ordpool bits leaked through).
    expect(typeof result).toBe('string');
    expect(result).toMatch(/^\d+$/); // decimal-string bigint, losslessly BigInt-parseable
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_cat21).toBe(0n);
    expect(resultBigInt & OrdpoolTransactionFlags.ordpool_inscription).toBe(0n);
  });
});


describe('Common.classifyTransaction — async ordpool flow', () => {

  let parseSpy: jest.SpyInstance;

  beforeEach(() => {
    parseSpy = jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransaction');
  });

  afterEach(() => {
    parseSpy.mockRestore();
  });

  it('includes ordpool flags in TransactionClassified.flags', async () => {
    const ordpool = OrdpoolTransactionFlags.ordpool_inscription | OrdpoolTransactionFlags.ordpool_inscription_mint;
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags | ordpool);

    const classified = await Common.classifyTransaction(createMockTx(), 840000);

    const flagsBigInt = BigInt(classified.flags);
    expect(flagsBigInt & OrdpoolTransactionFlags.ordpool_inscription).toBe(OrdpoolTransactionFlags.ordpool_inscription);
    expect(flagsBigInt & OrdpoolTransactionFlags.ordpool_inscription_mint).toBe(OrdpoolTransactionFlags.ordpool_inscription_mint);
  });

  it('classifyTransactions runs the parser per-tx and returns parallel results', async () => {
    const flagsByTxid: Record<string, bigint> = {
      a: OrdpoolTransactionFlags.ordpool_cat21,
      b: 0n,
      c: OrdpoolTransactionFlags.ordpool_rune,
    };
    parseSpy.mockImplementation(async (tx: any, flags: bigint) => flags | flagsByTxid[tx.txid]);

    const txs = [
      createMockTx({ txid: 'a' }),
      createMockTx({ txid: 'b' }),
      createMockTx({ txid: 'c' }),
    ];
    const classified = await Common.classifyTransactions(txs, 840000);

    expect(classified.length).toBe(3);
    expect(BigInt(classified[0].flags) & OrdpoolTransactionFlags.ordpool_cat21).toBe(OrdpoolTransactionFlags.ordpool_cat21);
    expect(BigInt(classified[1].flags) & OrdpoolTransactionFlags.ordpool_cat21).toBe(0n);
    expect(BigInt(classified[1].flags) & OrdpoolTransactionFlags.ordpool_rune).toBe(0n);
    expect(BigInt(classified[2].flags) & OrdpoolTransactionFlags.ordpool_rune).toBe(OrdpoolTransactionFlags.ordpool_rune);
  });

  it('preserves all per-tx flags when classifying a heterogeneous block', async () => {
    parseSpy.mockImplementation(async (tx: any, flags: bigint) => {
      if (tx.txid === 'cat21-mint') {
        return flags | OrdpoolTransactionFlags.ordpool_cat21 | OrdpoolTransactionFlags.ordpool_cat21_mint;
      }
      if (tx.txid === 'inscription') {
        return flags | OrdpoolTransactionFlags.ordpool_inscription | OrdpoolTransactionFlags.ordpool_inscription_mint;
      }
      return flags;
    });

    const txs = [
      createMockTx({ txid: 'coinbase' }),
      createMockTx({ txid: 'cat21-mint', locktime: 21 }),
      createMockTx({ txid: 'inscription' }),
      createMockTx({ txid: 'plain-tx' }),
    ];
    const classified = await Common.classifyTransactions(txs, 840000);

    expect(BigInt(classified[0].flags) & OrdpoolTransactionFlags.ordpool_cat21).toBe(0n);
    expect(BigInt(classified[1].flags) & OrdpoolTransactionFlags.ordpool_cat21).toBe(OrdpoolTransactionFlags.ordpool_cat21);
    expect(BigInt(classified[1].flags) & OrdpoolTransactionFlags.ordpool_cat21_mint).toBe(OrdpoolTransactionFlags.ordpool_cat21_mint);
    expect(BigInt(classified[2].flags) & OrdpoolTransactionFlags.ordpool_inscription).toBe(OrdpoolTransactionFlags.ordpool_inscription);
    expect(BigInt(classified[3].flags) & OrdpoolTransactionFlags.ordpool_inscription).toBe(0n);

    for (const tx of classified) {
      expect(typeof tx.flags).toBe('string');
      expect(tx.flags).toMatch(/^\d+$/); // decimal-string bigint, losslessly BigInt-parseable
    }
  });
});

describe('Common.getTransactionFlags: what is stored is the parser\'s answer', () => {
  // The flag windows (ordpool-parser ORDPOOL_FLAG_WINDOWS) are applied where flags are shown.
  // Stored flags without them stay comparable across blocks and need no new flag generation.
  let parseSpy: jest.SpyInstance;
  beforeEach(() => { parseSpy = jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransaction'); });
  afterEach(() => parseSpy.mockRestore());

  it('keeps a flag at the tx\'s own block on both sides of its window', async () => {
    const rune = OrdpoolTransactionFlags.ordpool_rune | OrdpoolTransactionFlags.ordpool_rune_mint;
    parseSpy.mockImplementation(async (_tx, flags: bigint) => flags | rune);
    for (const block_height of [839_999, 840_000]) {
      const stored = BigInt(await Common.getTransactionFlags(createMockTx({ txid: `at-${block_height}`, status: { confirmed: true, block_height } } as any), 980_000));
      expect(stored & rune).toBe(rune);
    }
  });

  it('keeps Labitbu on an unconfirmed tx and at its mint, also on the early-return path and from the memo', async () => {
    const labitbu = OrdpoolTransactionFlags.ordpool_labitbu;
    const mempoolTx = createMockTx({ txid: 'lab-mempool', status: { confirmed: false } } as any);
    (mempoolTx as any).flags = labitbu.toString();
    expect(BigInt(await Common.getTransactionFlags(mempoolTx)) & labitbu).toBe(labitbu);
    expect(BigInt(await Common.getTransactionFlags(mempoolTx)) & labitbu).toBe(labitbu);
    const minted = createMockTx({ txid: 'lab-mint', status: { confirmed: true, block_height: 908_100 } } as any);
    (minted as any).flags = labitbu.toString();
    expect(BigInt(await Common.getTransactionFlags(minted)) & labitbu).toBe(labitbu);
  });
});

describe('a transaction whose content takes its time to read, and one that does not', () => {
  const { ordpool_inscription_json: JSON_FLAG, ordpool_cat21: CAT_FLAG } = OrdpoolTransactionFlags;
  const flagsOf = (tx: { flags?: string | number }): [boolean, boolean] =>
    [JSON_FLAG, CAT_FLAG].map((flag) => (BigInt(tx.flags ?? 0) & flag) === flag) as [boolean, boolean];

  const push = (data: Buffer): Buffer => Buffer.concat([Buffer.from([0x4c, data.length]), data]);
  /** The witness of an inscription of JSON behind a content encoding. */
  const witnessOf = (encoding: string, body: Buffer): string[] => [
    '00'.repeat(64),
    Buffer.concat([
      Buffer.from([0x20]), Buffer.alloc(32, 1), Buffer.from([0xac, 0x00, 0x63, 0x03]), Buffer.from('ord'),
      Buffer.from([0x01, 0x01]), push(Buffer.from('application/json')),
      Buffer.from([0x01, 0x09]), push(Buffer.from(encoding)),
      Buffer.from([0x00]), push(body), Buffer.from([0x68]),
    ]).toString('hex'),
    'c0' + '01'.repeat(32),
  ];
  const json = Buffer.from('{"p":"example","n":1}');

  describe.each([
    ['br', brotliCompressSync(json)],
    ['gzip', gzipSync(json)],
  ])('content encoding %s', (encoding, body) => {
    const slow = (): TransactionExtended => createMockTx({
      txid: 'a'.repeat(64),
      vin: [{ is_coinbase: false, scriptsig: '', witness: witnessOf(encoding, body), prevout: { scriptpubkey: '', scriptpubkey_type: 'v1_p2tr', value: 10000 } }] as unknown as TransactionExtended['vin'],
    });
    const quick = (): TransactionExtended => createMockTx({ txid: 'b'.repeat(64), locktime: 21 });

    // The parser pauses before compressed content when its last pause is longer ago than 20 ms.
    beforeEach(() => new Promise((resolve) => setTimeout(resolve, 30)));

    it('in one block: each keeps its place and its own flags, and other work runs in between', async () => {
      const txs = [slow(), quick()];
      let done = false;
      let ranBefore = false;
      setTimeout(() => { ranBefore = !done; }, 0);
      const classified = await Common.classifyTransactions(txs, 840000);
      done = true;
      expect(ranBefore).toBe(true);
      expect(classified.map(({ txid }) => txid)).toEqual(txs.map(({ txid }) => txid));
      expect(classified.map(flagsOf)).toEqual([[true, false], [false, true]]);
      expect(txs.map(flagsOf)).toEqual([[true, false], [false, true]]);
    });

    it('from two callers at once: the quick one is through first, each has its own flags', async () => {
      const txs = [slow(), quick()];
      const through: string[] = [];
      const classified = await Promise.all(txs.map(async (tx) => {
        const answer = await Common.classifyTransaction(tx, 840000);
        through.push(tx.txid);
        return answer;
      }));
      expect(through).toEqual([txs[1].txid, txs[0].txid]);
      expect(classified.map(flagsOf)).toEqual([[true, false], [false, true]]);
      expect(txs.map(flagsOf)).toEqual([[true, false], [false, true]]);
    });
  });
});
