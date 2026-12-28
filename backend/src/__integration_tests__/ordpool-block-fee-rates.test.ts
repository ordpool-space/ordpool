/** What the node answers for the block under test, see `statsOf`. */
const mockNode = { stats: {} as Record<string, unknown> };

jest.mock('../api/bitcoin/bitcoin-client', () => ({
  __esModule: true,
  default: {
    getBlockStats: async () => mockNode.stats,
    getBlockHeader: async () => '00'.repeat(80),
  },
}));

import DB from '../database';
import blocks from '../api/blocks';
import ordpoolDatabaseMigration from '../api/ordpool-database-migration';
import BlocksRepository from '../repositories/BlocksRepository';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * The fee rates of a block keep their decimals: from the node's answer through
 * `blocks` in MariaDB to the block the API serves. Block 981527 has a fee span
 * around 0.2 sat/vB; stored as a whole number its median reads "0 sat/vB".
 */
describe('fee rates of a stored block (integration, live MariaDB)', () => {
  const COLUMNS = ['avg_fee_rate', 'median_fee'];
  const BEFORE_FEE_DECIMALS = 16;
  const HEIGHT = 981_527;
  const WEIGHT = 3_994_052; // weight and fees of block 981527, and the weight of all its transactions but the coinbase
  const FEES = 552_566;
  const PAYING_WEIGHT = 3_991_944;
  const hashOf = (height: number): string => height.toString(16).padStart(64, '0');
  const migrate = (): Promise<void> => ordpoolDatabaseMigration.$initializeOrMigrateDatabase();
  let poolId: number;

  async function columnTypes(): Promise<string[]> {
    const [rows] = await DB.query(
      `SELECT CONCAT(COLUMN_NAME, ' ', COLUMN_TYPE, ' ', IS_NULLABLE, ' ', COLUMN_DEFAULT) AS type FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'blocks' AND COLUMN_NAME IN (?) ORDER BY COLUMN_NAME`, [COLUMNS]);
    return (rows as { type: string }[]).map((r) => r.type);
  }
  async function storedRates(): Promise<[number, number, number][]> {
    const [rows] = await DB.query('SELECT height, median_fee, avg_fee_rate FROM blocks ORDER BY height');
    return (rows as { height: number; median_fee: number; avg_fee_rate: number }[]).map((r) => [r.height, r.median_fee, r.avg_fee_rate]);
  }

  /** `getblockstats` of a block: Bitcoin Core answers `avgfeerate` in whole sat/vB. */
  const statsOf = (totalfee: number, total_weight: number): Record<string, unknown> => ({
    avgfee: 55, avgfeerate: total_weight ? Math.floor(totalfee * 4 / total_weight) : 0, total_weight, feerate_percentiles: [0, 0, 0, 0, 0], minfeerate: 0, maxfeerate: 60, totalfee,
    ins: 11134, outs: 20825, total_out: 347283470005, total_size: 1183286, txs: 10027, utxo_increase: 9691,
    swtxs: 1598, swtotal_size: 466048, swtotal_weight: 1122940,
  });

  /** A block as the backend builds and stores it when the node reports it. */
  async function mine(height: number, weight: number, totalFees: number, rates: number[]): Promise<void> {
    mockNode.stats = statsOf(totalFees, rates.length ? PAYING_WEIGHT : 0);
    const tx = (i: number, rest: object): any => ({
      txid: i.toString(16).padStart(64, 'a'), version: 2, locktime: 0, size: 100, weight: 400_000, vsize: 100_000, fee: 0, status: { confirmed: true },
      vin: [], vout: [], ...rest,
    });
    const coinbase = tx(0, {
      weight: 400, vsize: 100, vin: [{ is_coinbase: true, scriptsig: '03b7fa0e', sequence: 0 }],
      vout: [{ value: 312_500_000 + totalFees, scriptpubkey: '51', scriptpubkey_asm: 'OP_1', scriptpubkey_type: 'unknown' }],
    });
    const id = hashOf(height);
    const extended = await blocks.$getBlockExtended({
      id, height, version: 1, timestamp: 1_798_181_524 + height - HEIGHT, mediantime: 1_798_180_436, bits: 386012937, nonce: 1, difficulty: 1,
      merkle_root: '00'.repeat(32), tx_count: rates.length + 1, size: 1_183_853, weight, previousblockhash: hashOf(height - 1), stale: false,
    } as any, [coinbase, ...rates.map((effectiveFeePerVsize, i) => tx(i + 1, { effectiveFeePerVsize, fee: effectiveFeePerVsize * 100_000 }))],
    { id: poolId, uniqueId: 0, name: 'Unknown', link: '', slug: 'unknown', addresses: [], regexes: [] } as any);
    await BlocksRepository.$saveBlockInDatabase(extended);
  }

  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await DB.query('UPDATE pools SET unique_id = 0 WHERE id = ?', [poolId]);
  });
  afterAll(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
  });

  test('a rate below 1 sat/vB and one with decimals above it are served as they are, an empty block has 0', async () => {
    await mine(HEIGHT, WEIGHT, FEES, Array(10).fill(0.20228310502283106));
    await mine(HEIGHT + 1, WEIGHT, 3_274_625, Array(10).fill(3.28));
    await mine(HEIGHT + 2, 1200, 0, []);

    const served = await Promise.all([0, 1, 2].map((i) => BlocksRepository.$getBlockByHeight(HEIGHT + i)));
    const rates = served.map((b) => [b?.extras.medianFee, b?.extras.avgFeeRate]);
    expect(rates[0][0]).toBeCloseTo(0.20228310502283106, 12);
    expect(rates[0][1]).toBeCloseTo(0.5536811, 6); // 552566 / (3991944 / 4)
    expect(rates[1][0]).toBeCloseTo(3.28, 12);
    expect(rates[1][1]).toBeCloseTo(3.2812334, 6); // 3274625 / (3991944 / 4)
    expect(rates[2]).toEqual([0, 0]);
    expect(served[0]?.extras.feeRange[3]).toBe(0.20228310502283106);
  });

  // Block 955609 with the numbers Bitcoin Core's getblockstats gives for it. For a stale block the node is not asked.
  test('a stale block gets the averages the node would give it, without its coinbase', async () => {
    const tx = (weight: number, fee: number): any => ({ weight, vsize: weight / 4, fee, vin: [{}], vout: [{ value: 1 }] });
    const block = { id: hashOf(955_609), height: 955_609, stale: true, weight: 8_810, size: 2_000, timestamp: 1 } as any;
    expect(await blocks.$getBlockStats(block, [tx(7_728, 0), tx(758, 14_189)])).toMatchObject({ totalfee: 14_189, total_weight: 758, avgfee: 14_189, avgfeerate: 74 });
    expect(await blocks.$getBlockStats(block, [tx(7_728, 0)])).toMatchObject({ totalfee: 0, total_weight: 0, avgfee: 0, avgfeerate: 0 });
  });

  test('recomputed effective rates are stored with their decimals', async () => {
    await insertTestBlock({ height: HEIGHT, hash: hashOf(HEIGHT), poolId });
    await BlocksRepository.$saveEffectiveFeeStats(hashOf(HEIGHT), { medianFee: 0.171, feeRange: [0.1, 0.1, 0.1, 0.171, 0.2, 0.3, 9] });
    expect((await BlocksRepository.$getBlockByHeight(HEIGHT))?.extras.medianFee).toBe(0.171);
  });

  describe('a database whose rates are whole numbers', () => {
    beforeEach(async () => {
      await DB.query(`ALTER TABLE blocks
        MODIFY COLUMN median_fee BIGINT UNSIGNED NOT NULL DEFAULT 0, MODIFY COLUMN avg_fee_rate BIGINT UNSIGNED NOT NULL DEFAULT 0`);
      await DB.query(`UPDATE state SET number = ${BEFORE_FEE_DECIMALS} WHERE name = 'ordpool_schema_version'`);
      expect(await columnTypes()).toEqual(['avg_fee_rate bigint(20) unsigned NO 0', 'median_fee bigint(20) unsigned NO 0']);
    });
    afterEach(migrate);

    test('keeps every row as it is, and blocks written from now on carry decimals', async () => {
      const stored: [number, number, number][] = [[HEIGHT - 3, 0, 0], [HEIGHT - 2, 1, 7], [HEIGHT - 1, 2_000_000, 1_500_000]];
      for (const [height, median, average] of stored) {
        await insertTestBlock({ height, hash: hashOf(height), poolId, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
        await DB.query('UPDATE blocks SET median_fee = ?, avg_fee_rate = ? WHERE height = ?', [median, average, height]);
      }
      const all = async (): Promise<unknown> => (await DB.query('SELECT * FROM blocks ORDER BY height'))[0];
      const before = await all();

      await migrate();
      expect(await columnTypes()).toEqual(['avg_fee_rate double unsigned NO 0', 'median_fee double unsigned NO 0']);
      expect(await storedRates()).toEqual(stored);
      expect(await all()).toEqual(before);

      await mine(HEIGHT, WEIGHT, FEES, Array(10).fill(0.25));
      expect((await storedRates()).at(-1)).toEqual([HEIGHT, 0.25, FEES / (PAYING_WEIGHT / 4)]);
    });

    test('changes the table in one statement, and a second run changes nothing', async () => {
      const spy = jest.spyOn(DB, 'query');
      await migrate();
      const alters = spy.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.sql)).filter((sql) => /ALTER TABLE/i.test(sql));
      spy.mockRestore();
      expect(alters).toHaveLength(1);
      expect(alters[0]).toMatch(/^ALTER TABLE blocks WAIT 10\s/);
      await mine(HEIGHT, WEIGHT, FEES, Array(10).fill(0.25));
      await DB.query(`UPDATE state SET number = ${BEFORE_FEE_DECIMALS} WHERE name = 'ordpool_schema_version'`);
      await migrate();
      expect(await columnTypes()).toEqual(['avg_fee_rate double unsigned NO 0', 'median_fee double unsigned NO 0']);
      expect(await storedRates()).toEqual([[HEIGHT, 0.25, FEES / (PAYING_WEIGHT / 4)]]);
    });
  });
});
