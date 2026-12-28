import * as fs from 'fs';
import * as path from 'path';
import DB from '../database';
import { compareFeeRates, FeeRateOptions, NodeFeeStats, recalculateFeeRates } from '../tasks/_ordpool/recalculate-fee-rates';
import { cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/** The run against MariaDB: which rows it changes, which it leaves, and that nothing else in them moves. */
describe('recalculate-fee-rates (integration, live MariaDB)', () => {
  const HEIGHT = 981_527;
  const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
  const OPTIONS: FeeRateOptions = { mode: 'write', rates: 'median-and-average', start: HEIGHT - 100, end: HEIGHT + 100, pauseMs: 50, dailyPause: { from: '03:20', to: '04:30' } };
  let poolId: number;
  let lines: string[];
  let pauses: number[];
  /** What the node is asked, and what it answers where a test says so. */
  let asked: string[];
  let answers: Record<string, NodeFeeStats>;

  /** A stored block: its rates as whole numbers, `rates` in its summary behind the coinbase. */
  async function store(height: number, rates: number[] | null, { median = 0, average = 0, fees = 552_566, txs = (rates?.length ?? 9) + 1 } = {}): Promise<void> {
    await insertTestBlock({ height, hash: hashOf(height), poolId, weight: 3_994_052, tx_count: txs, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
    await DB.query(`UPDATE blocks SET median_fee = ?, avg_fee_rate = ?, fees = ?, fee_span = '[0.1,0.2,0.2,0.2,0.2,0.3,60]', index_version = 1 WHERE height = ?`, [median, average, fees, height]);
    if (!rates) { return; }
    const summary = [0, ...rates].map((rate, i) => ({ txid: i.toString(16).padStart(64, 'a'), fee: rate * 100_000, vsize: i ? 100_000 : 100, value: 1, rate, flags: 0, time: 1 }));
    await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 2)', [height, hashOf(height), JSON.stringify(summary)]);
  }
  /** `getblockstats`: the fees of the row over the weight of block 981527 without its coinbase. */
  const PAYING_WEIGHT = 3_991_944;
  const statsOf = (totalfee: number, total_weight = PAYING_WEIGHT): NodeFeeStats => ({ totalfee, total_weight, avgfeerate: Math.floor(totalfee * 4 / total_weight) });
  async function readStats(hash: string): Promise<NodeFeeStats> {
    asked.push(hash);
    if (answers[hash]) { return answers[hash]; }
    const [found] = await DB.query('SELECT fees FROM blocks WHERE hash = ?', [hash]);
    return statsOf((found as { fees: number }[])[0].fees);
  }
  const run = (options: Partial<FeeRateOptions> = {}, stop = new AbortController().signal, now = '2026-12-27T12:00:00Z') => recalculateFeeRates({ ...OPTIONS, ...options }, {
    readStats, now: () => new Date(now), pause: async (ms) => { pauses.push(ms); }, log: (line) => lines.push(line),
  }, stop);
  const rows = async (): Promise<Record<string, any>[]> => (await DB.query('SELECT * FROM blocks ORDER BY height'))[0] as Record<string, any>[];
  const rates = async (): Promise<number[][]> => (await rows()).map((r) => [r.height, r.median_fee, r.avg_fee_rate]);
  const AVERAGE = 552_566 / (PAYING_WEIGHT / 4);

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);
  beforeEach(async () => {
    [lines, pauses, asked, answers] = [[], [], [], {}];
    await cleanupTestData();
    poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
  });
  afterAll(cleanupTestData);

  test('nothing starts it but the command: no other code of the backend refers to it', () => {
    const src = path.join(__dirname, '..');
    const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? sources(path.join(dir, e.name)) : [path.join(dir, e.name)]);
    const using = sources(src).filter((f) => f.endsWith('.ts') && /from '[^']*\/recalculate-fee-rates'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(src, f));
    expect(using.sort()).toEqual(['__integration_tests__/recalculate-fee-rates.test.ts', 'tasks/_ordpool/recalculate-fee-rates.test.ts']);
  });

  test('restores both rates and changes nothing else in the row or the summary', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    await store(HEIGHT + 1, Array(10).fill(3.25), { median: 3, average: 3, fees: 3_274_625 });
    const summaries = async (): Promise<unknown> => (await DB.query('SELECT * FROM blocks_summaries ORDER BY height'))[0];
    const [before, summariesBefore] = [await rows(), await summaries()];

    expect(await run()).toEqual({ result: 'complete', counts: { restored: 2, unchanged: 0, medianKept: 0, withoutSummary: 0, changedMeanwhile: 0, feesDiffer: 0 } });
    expect(await rows()).toEqual([
      { ...before[0], median_fee: 0.25, avg_fee_rate: AVERAGE },
      { ...before[1], median_fee: 3.25, avg_fee_rate: 3_274_625 / (PAYING_WEIGHT / 4) },
    ]);
    expect(await summaries()).toEqual(summariesBefore);
    expect(lines).toContain(`block ${HEIGHT} ${hashOf(HEIGHT)}: median 0 -> 0.25, average 0 -> ${AVERAGE}`);
    expect(pauses).toEqual([50, 50]);
  });

  test('a dry run reports the same and writes nothing', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    const before = await rows();
    expect((await run({ mode: 'dry-run' })).counts.restored).toBe(1);
    expect(await rows()).toEqual(before);
  });

  test('leaves a row without a whole summary as it is and counts it', async () => {
    await store(HEIGHT, null);
    await store(HEIGHT + 1, [], { txs: 10 });
    await store(HEIGHT + 2, Array(5).fill(0.25), { txs: 10 });
    const before = await rows();
    expect((await run()).counts).toEqual({ restored: 0, unchanged: 0, medianKept: 0, withoutSummary: 3, changedMeanwhile: 0, feesDiffer: 0 });
    expect(await rows()).toEqual(before);
  });

  test('a median from another method stays while the average gets its decimals, an empty block stays 0', async () => {
    await store(HEIGHT, [19.5], { median: 19 }); // half empty: the median of the whole block space is 0
    await store(HEIGHT + 1, [], { fees: 0 });
    await store(HEIGHT + 2, Array(10).fill(2.5), { median: 2 });
    await store(HEIGHT + 3, Array(10).fill(2.501), { median: 2 });
    await store(HEIGHT + 4, Array(10).fill(0.25), { average: 40 });
    expect((await run()).counts).toEqual({ restored: 4, unchanged: 1, medianKept: 2, withoutSummary: 0, changedMeanwhile: 0, feesDiffer: 0 });
    expect(await rates()).toEqual([[HEIGHT, 19, AVERAGE], [HEIGHT + 1, 0, 0], [HEIGHT + 2, 2.5, AVERAGE], [HEIGHT + 3, 2, AVERAGE], [HEIGHT + 4, 0.25, AVERAGE]]);
    expect(lines).toContain(`block ${HEIGHT} ${hashOf(HEIGHT)}: median 19 -> 19, average 0 -> ${AVERAGE}, computed median 0 not taken`);
  });

  test('works only on its range, from the top, and the same command continues a stopped run', async () => {
    for (const offset of [-101, -1, 0, 1, 101]) { await store(HEIGHT + offset, Array(10).fill(0.25)); }
    const stop = new AbortController();
    const stopped = await recalculateFeeRates(OPTIONS, {
      readStats, now: () => new Date('2026-12-27T12:00:00Z'), pause: async () => stop.abort(), log: () => undefined,
    }, stop.signal);
    expect([stopped.result, stopped.counts.restored]).toEqual(['stopped', 1]);
    expect((await rates()).map(([, median]) => median)).toEqual([0, 0, 0, 0.25, 0]);

    expect((await run()).counts.restored).toBe(2);
    expect((await rates()).map(([, median]) => median)).toEqual([0, 0.25, 0.25, 0.25, 0]);
    expect((await run()).counts).toEqual({ restored: 0, unchanged: 0, medianKept: 0, withoutSummary: 0, changedMeanwhile: 0, feesDiffer: 0 });
  });

  test('a row the backend writes in the meantime keeps what the backend wrote', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    const query = DB.query.bind(DB);
    const spy = jest.spyOn(DB, 'query').mockImplementation((async (sql: string, params: unknown[]) => {
      if (sql.startsWith('UPDATE blocks')) { await query('UPDATE blocks SET median_fee = 0.7 WHERE height = ?', [HEIGHT]); }
      return query(sql, params as never);
    }) as never);
    const { counts } = await run();
    spy.mockRestore();
    expect(counts.changedMeanwhile).toBe(1);
    expect(await rates()).toEqual([[HEIGHT, 0.7, 0]]);
  });

  test('starts no block in the daily pause, Berlin time', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    const times = ['2026-12-27T02:30:00Z', '2026-12-27T03:29:00Z', '2026-12-27T03:30:00Z'];
    await recalculateFeeRates(OPTIONS, {
      readStats, now: () => new Date(times.shift() ?? 'none left'), pause: async (ms) => { pauses.push(ms); }, log: (line) => lines.push(line),
    }, new AbortController().signal);
    expect(pauses).toEqual([5000, 5000, 50]);
    expect(lines[1]).toMatch(/^waiting for the end of the daily pause at 04:30/);
    expect((await rates())[0][1]).toBe(0.25);
  });

  test('a block whose fees the node counts otherwise stays as it is, a stale one is not asked for', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    await store(HEIGHT + 1, Array(10).fill(0.25));
    await DB.query('UPDATE blocks SET stale = 1 WHERE height = ?', [HEIGHT + 1]);
    answers[hashOf(HEIGHT)] = statsOf(552_567);
    const before = await rows();
    for (const rates of ['average', 'median-and-average'] as const) {
      expect((await run({ rates })).counts).toMatchObject({ restored: 0, feesDiffer: 1 });
    }
    expect(await rows()).toEqual(before);
    expect(asked).toEqual([hashOf(HEIGHT), hashOf(HEIGHT)]);
    expect(lines).toContain(`block ${HEIGHT} ${hashOf(HEIGHT)}: fees 552566 in the row, 552567 at the node, left as it is`);
  });

  /** Mainnet blocks: fees, weight of the block, `total_weight` of getblockstats. */
  const BLOCKS: [number, number, number, number][] = [[291_157, 2_837_957, 165_212, 144_632], [344_721, 10_000, 45_096, 1_032], [955_609, 14_189, 8_810, 758], [981_527, 552_566, 3_994_052, 3_991_944]];
  const MAINNET: Partial<FeeRateOptions> = { rates: 'average', start: 0, end: 981_527 };
  /** Those blocks with an average over the weight of the whole block, and a median and summary the run must not touch. */
  async function storeMainnetBlocks(): Promise<void> {
    for (const [height, fees, weight, paying] of BLOCKS) {
      await store(height, Array(3).fill(7.5), { median: 7, average: fees / (weight / 4), fees });
      answers[hashOf(height)] = statsOf(fees, paying);
    }
  }
  const compare = () => compareFeeRates({ ...OPTIONS, ...MAINNET, mode: 'compare', rates: null }, {
    readStats, now: () => new Date('2026-12-27T12:00:00Z'), pause: async () => undefined, log: (line) => lines.push(line),
  }, new AbortController().signal);

  test('corrects the average alone, also one with decimals, and logs what it was', async () => {
    await storeMainnetBlocks();
    const summaries = async (): Promise<unknown> => (await DB.query('SELECT * FROM blocks_summaries ORDER BY height'))[0];
    const [before, summariesBefore] = [await rows(), await summaries()];

    expect((await run({ ...MAINNET, mode: 'dry-run' })).counts).toMatchObject({ restored: 4 });
    expect(await rows()).toEqual(before);
    expect((await run(MAINNET)).counts).toEqual({ restored: 4, unchanged: 0, medianKept: 0, withoutSummary: 0, changedMeanwhile: 0, feesDiffer: 0 });
    expect(await rows()).toEqual(before.map((row, i) => ({ ...row, avg_fee_rate: BLOCKS[i][1] / (BLOCKS[i][3] / 4) })));
    expect((await rates()).map(([, , average]) => Math.floor(average))).toEqual([78, 38, 74, 0]);
    expect(await summaries()).toEqual(summariesBefore);
    expect(lines).toContain(`block 291157 ${hashOf(291_157)}: average ${2_837_957 / (165_212 / 4)} -> ${2_837_957 / (144_632 / 4)}`);
    expect((await run(MAINNET)).counts).toMatchObject({ restored: 0, unchanged: 4 });
  });

  test('an average the backend writes in the meantime stays', async () => {
    await store(HEIGHT, null, { average: 0.5533888892783569 });
    const query = DB.query.bind(DB);
    const spy = jest.spyOn(DB, 'query').mockImplementation((async (sql: string, params: unknown[]) => {
      if (sql.startsWith('UPDATE blocks')) { await query('UPDATE blocks SET avg_fee_rate = 0.7 WHERE height = ?', [HEIGHT]); }
      return query(sql, params as never);
    }) as never);
    const { counts } = await run({ rates: 'average' });
    spy.mockRestore();
    expect(counts).toMatchObject({ restored: 0, changedMeanwhile: 1 });
    expect(await rates()).toEqual([[HEIGHT, 0, 0.7]]);
  });

  test('a comparison names every average outside the whole number of the node and writes nothing', async () => {
    await storeMainnetBlocks();
    const before = await rows();
    expect(await compare()).toEqual({ result: 'complete', counts: { exact: 0, inRange: 1, outOfRange: 3, feesDiffer: 0, changedMeanwhile: 0 } });
    expect(await rows()).toEqual(before);
    expect(lines.filter((line) => line.includes('out of range'))).toHaveLength(3);
    expect(lines).toContain(`block 955609 ${hashOf(955_609)}: average ${14_189 / (8_810 / 4)} is out of range, avgfeerate 74, computed ${14_189 / (758 / 4)}`);

    await run(MAINNET);
    answers[hashOf(291_157)] = statsOf(1, 144_632);
    expect((await compare()).counts).toEqual({ exact: 3, inRange: 0, outOfRange: 0, feesDiffer: 1, changedMeanwhile: 0 });
  });

  test('a node that does not answer ends the run', async () => {
    await store(HEIGHT, Array(10).fill(0.25));
    const broken = recalculateFeeRates({ ...OPTIONS, rates: 'average' }, {
      readStats: async () => { throw new Error('no answer'); }, now: () => new Date('2026-12-27T12:00:00Z'), pause: async () => undefined, log: () => undefined,
    }, new AbortController().signal);
    await expect(broken).rejects.toThrow('no answer');
    expect(await rates()).toEqual([[HEIGHT, 0, 0]]);
  });
});
