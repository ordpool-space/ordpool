import DB from '../database';
import BlocksRepository from '../repositories/BlocksRepository';
import OrdpoolBlocksRepository, { OrdpoolDatabaseBlock } from '../repositories/OrdpoolBlocksRepository';
import {
  cleanupOrdpoolStats,
  cleanupTestData,
  insertTestBlock,
  insertTestPool,
  setupOrdpoolTestDatabase,
  waitForDatabase,
} from './test-helpers';

/**
 * A block's seven activity lists (rune/brc20/src20/cat21 mints, rune etches,
 * brc20/src20 deploys) as `$getBlockByHeight` returns them.
 *
 * The lists are 1:n per block. Production blocks carry hundreds of rows in
 * several of them at once (measured on happysrv 2026-12-09: height 878819 has
 * 26 rune mints, 22 brc20 mints, 387 rune etches, 570 brc20 deploys). Joining
 * all seven tables before aggregating multiplies those counts per block, which
 * ran into the 180 s DB timeout for such heights.
 */

const HEIGHT = 878_819;
const HASH = '0000000000000000000000000000000000000000000000000000000activity01';
const txid = (tag: string, i: number): string => `${tag}${String(i).padStart(64 - tag.length, '0')}`;

interface Fixture {
  runeMints: Array<[string, number]>;
  brc20Mints: Array<[string, number]>;
  src20Mints: Array<[string, number]>;
  cat21Mints: number;
  runeEtches: number;
  brc20Deploys: number;
  src20Deploys: number;
}

async function insertRows(table: string, cols: string[], rows: unknown[][]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await DB.query(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
      chunk.flat(),
    );
  }
}

async function seed(f: Fixture): Promise<void> {
  await DB.query('INSERT INTO ordpool_stats (hash, height, analyser_version) VALUES (?, ?, 1)', [HASH, HEIGHT]);
  const mint = (rows: Array<[string, number]>): unknown[][] => rows.map(([id, count]) => [HASH, HEIGHT, id, count]);
  await insertRows('ordpool_stats_rune_mint', ['hash', 'height', 'identifier', 'count'], mint(f.runeMints));
  await insertRows('ordpool_stats_brc20_mint', ['hash', 'height', 'identifier', 'count'], mint(f.brc20Mints));
  await insertRows('ordpool_stats_src20_mint', ['hash', 'height', 'identifier', 'count'], mint(f.src20Mints));
  await insertRows('ordpool_stats_cat21_mint',
    ['hash', 'height', 'txid', 'tx_index', 'fee_rate', 'block_time', 'fee', 'size', 'weight', 'value', 'first_owner', 'genesis', 'cat_colors', 'gender', 'design_index', 'design_pose', 'design_expression', 'design_pattern', 'design_facing', 'laser_eyes', 'background', 'background_colors', 'crown', 'glasses', 'glasses_colors'],
    Array.from({ length: f.cat21Mints }, (_, i) => [HASH, HEIGHT, txid('c', i), i, 1.5, '2025-01-01 00:00:00', 1000 + i, 200, 800 + i, 546, 'bc1powner', 0, '#000', 'Male', 0, 'Standing', 'Smile', 'Solid', 'Left', 'None', 'Orange', '#fff', 'None', 'None', '#000']));
  await insertRows('ordpool_stats_rune_etch',
    ['hash', 'height', 'txid', 'rune_id', 'rune_name', 'divisibility', 'premine', 'symbol', 'cap', 'amount', 'turbo'],
    Array.from({ length: f.runeEtches }, (_, i) => [HASH, HEIGHT, txid('e', i), `${HEIGHT}:${i}`, `RUNE${i}`, 2, '1000', 'R', '21000000', '100', i % 2]));
  await insertRows('ordpool_stats_brc20_deploy',
    ['hash', 'height', 'txid', 'ticker', 'max_supply', 'mint_limit', 'decimals'],
    Array.from({ length: f.brc20Deploys }, (_, i) => [HASH, HEIGHT, txid('b', i), `b${i}`, '21000000', '1000', '18']));
  await insertRows('ordpool_stats_src20_deploy',
    ['hash', 'height', 'txid', 'ticker', 'max_supply', 'mint_limit', 'decimals'],
    Array.from({ length: f.src20Deploys }, (_, i) => [HASH, HEIGHT, txid('s', i), `s${i}`, '1000000', '100', '0']));
}

/**
 * The seven list expressions as they read up to ordpool cf7e06b73
 * (`OrdpoolBlocksRepository.ts` ORDPOOL_BLOCK_DB_FIELDS, joined in
 * `BlocksRepository.$getBlockByHeight`), the reference the current query must
 * reproduce on a fixture without count ties.
 */
const REFERENCE_QUERY = `
  SELECT ordpool_stats.analyser_version AS analyserVersion,
    GROUP_CONCAT(DISTINCT CONCAT(rune_mint.identifier, ',',  rune_mint.count)  ORDER BY rune_mint.count DESC) AS runeMintActivity,
    GROUP_CONCAT(DISTINCT CONCAT(brc20_mint.identifier, ',', brc20_mint.count) ORDER BY brc20_mint.count DESC) AS brc20MintActivity,
    GROUP_CONCAT(DISTINCT CONCAT(src20_mint.identifier, ',', src20_mint.count) ORDER BY src20_mint.count DESC) AS src20MintActivity,
    GROUP_CONCAT(DISTINCT CONCAT(cat21_mint.txid, '|', cat21_mint.fee, '|', cat21_mint.weight) SEPARATOR ',') AS cat21MintActivity,
    GROUP_CONCAT(DISTINCT CONCAT(rune_etch.txid, '|', rune_etch.rune_id, '|', COALESCE(rune_etch.rune_name, ''), '|', COALESCE(rune_etch.divisibility, ''), '|', COALESCE(rune_etch.premine, ''), '|', COALESCE(rune_etch.symbol, ''), '|', COALESCE(rune_etch.cap, ''), '|', COALESCE(rune_etch.amount, ''), '|', COALESCE(rune_etch.offset_start, ''), '|', COALESCE(rune_etch.offset_end, ''), '|', COALESCE(rune_etch.height_start, ''), '|', COALESCE(rune_etch.height_end, ''), '|', IF(rune_etch.turbo, '1', ''))) AS runeEtchAttempts,
    GROUP_CONCAT(DISTINCT CONCAT(COALESCE(brc20_deploy.txid, ''), '|', COALESCE(brc20_deploy.ticker, ''), '|', COALESCE(brc20_deploy.max_supply, ''), '|', COALESCE(brc20_deploy.mint_limit, ''), '|', COALESCE(brc20_deploy.decimals, ''))) AS brc20DeployAttempts,
    GROUP_CONCAT(DISTINCT CONCAT(COALESCE(src20_deploy.txid, ''), '|', COALESCE(src20_deploy.ticker, ''), '|', COALESCE(src20_deploy.max_supply, ''), '|', COALESCE(src20_deploy.mint_limit, ''), '|', COALESCE(src20_deploy.decimals, ''))) AS src20DeployAttempts
  FROM blocks
  LEFT JOIN ordpool_stats ON blocks.hash = ordpool_stats.hash
  LEFT JOIN ordpool_stats_rune_mint    rune_mint    ON rune_mint.hash  = blocks.hash
  LEFT JOIN ordpool_stats_brc20_mint   brc20_mint   ON brc20_mint.hash = blocks.hash
  LEFT JOIN ordpool_stats_src20_mint   src20_mint   ON src20_mint.hash = blocks.hash
  LEFT JOIN ordpool_stats_cat21_mint   cat21_mint   ON cat21_mint.hash = blocks.hash
  LEFT JOIN ordpool_stats_rune_etch    rune_etch    ON rune_etch.hash    = blocks.hash
  LEFT JOIN ordpool_stats_brc20_deploy brc20_deploy ON brc20_deploy.hash = blocks.hash
  LEFT JOIN ordpool_stats_src20_deploy src20_deploy ON src20_deploy.hash = blocks.hash
  WHERE blocks.height = ? AND stale = 0
  GROUP BY blocks.hash`;

async function lists(): Promise<Record<string, unknown>> {
  const block = await BlocksRepository.$getBlockByHeight(HEIGHT);
  const s = block?.extras?.ordpoolStats;
  if (!s) { throw new Error('block without ordpool stats'); }
  return {
    runeMintActivity: s.runes.runeMintActivity,
    runeEtchAttempts: s.runes.runeEtchAttempts,
    brc20MintActivity: s.brc20.brc20MintActivity,
    brc20DeployAttempts: s.brc20.brc20DeployAttempts,
    src20MintActivity: s.src20.src20MintActivity,
    src20DeployAttempts: s.src20.src20DeployAttempts,
    minimalCat21MintActivity: s.cat21.minimalCat21MintActivity,
  };
}

describe('$getBlockByHeight activity lists (real MariaDB)', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    await cleanupOrdpoolStats();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await insertTestBlock({ height: HEIGHT, hash: HASH, poolId });
  });

  afterAll(async () => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
  });

  test('every list equals the reference query, for a block with rows in all seven tables', async () => {
    await seed({
      runeMints: [['840000:1', 9], ['840000:2', 7], ['840000:3', 5], ['840000:4', 3]],
      brc20Mints: [['ordi', 8], ['sats', 6], ['pepe', 4]],
      src20Mints: [['stamp', 5], ['kevin', 2]],
      cat21Mints: 3, runeEtches: 4, brc20Deploys: 4, src20Deploys: 2,
    });
    const [rows]: any = await DB.query(REFERENCE_QUERY, [HEIGHT]);
    const reference = OrdpoolBlocksRepository.formatDbBlockIntoOrdpoolStats(rows[0] as OrdpoolDatabaseBlock)!;
    const current = await lists();
    expect(current).toEqual({
      runeMintActivity: reference.runes.runeMintActivity,
      runeEtchAttempts: reference.runes.runeEtchAttempts,
      brc20MintActivity: reference.brc20.brc20MintActivity,
      brc20DeployAttempts: reference.brc20.brc20DeployAttempts,
      src20MintActivity: reference.src20.src20MintActivity,
      src20DeployAttempts: reference.src20.src20DeployAttempts,
      minimalCat21MintActivity: reference.cat21.minimalCat21MintActivity,
    });
    expect(current.runeMintActivity).toEqual([['840000:1', 9], ['840000:2', 7], ['840000:3', 5], ['840000:4', 3]]);
    expect((current.runeEtchAttempts as unknown[]).length).toBe(4);
    expect((current.minimalCat21MintActivity as unknown[]).length).toBe(3);
  });

  test('equal counts are ordered by identifier', async () => {
    await seed({
      runeMints: [['840000:9', 4], ['840000:10', 4], ['840000:2', 7]],
      brc20Mints: [['zzzz', 3], ['aaaa', 3]],
      src20Mints: [['mmmm', 1], ['bbbb', 1]],
      cat21Mints: 0, runeEtches: 0, brc20Deploys: 0, src20Deploys: 0,
    });
    const current = await lists();
    // ascii_bin for rune ids: '840000:10' sorts before '840000:9'
    expect(current.runeMintActivity).toEqual([['840000:2', 7], ['840000:10', 4], ['840000:9', 4]]);
    expect(current.brc20MintActivity).toEqual([['aaaa', 3], ['zzzz', 3]]);
    expect(current.src20MintActivity).toEqual([['bbbb', 1], ['mmmm', 1]]);
  });

  test('a block shaped like height 878819 returns every row, in insertion order, quickly', async () => {
    const mints = (tag: string, n: number): Array<[string, number]> => Array.from({ length: n }, (_, i) => [`${tag}${i}`, n - i]);
    await seed({
      runeMints: mints('1:', 26), brc20Mints: mints('t', 22), src20Mints: [],
      cat21Mints: 0, runeEtches: 387, brc20Deploys: 570, src20Deploys: 0,
    });
    const started = Date.now();
    const current = await lists();
    const elapsedMs = Date.now() - started;
    expect((current.runeMintActivity as unknown[]).length).toBe(26);
    expect((current.brc20MintActivity as unknown[]).length).toBe(22);
    const etches = current.runeEtchAttempts as Array<{ runeId: string }>;
    expect(etches.map((e) => e.runeId)).toEqual(Array.from({ length: 387 }, (_, i) => `${HEIGHT}:${i}`));
    const deploys = current.brc20DeployAttempts as Array<{ ticker: string }>;
    expect(deploys.map((d) => d.ticker)).toEqual(Array.from({ length: 570 }, (_, i) => `b${i}`));
    // Joined, these lists are 26 × 22 × 387 × 570 ≈ 126 million rows.
    expect(elapsedMs).toBeLessThan(2000);
  }, 200000);

  test('the slim read touches no activity table and carries no ordpool stats; the full read is unchanged', async () => {
    await seed({
      runeMints: [['840000:1', 2]], brc20Mints: [['ordi', 1]], src20Mints: [['stamp', 1]],
      cat21Mints: 1, runeEtches: 1, brc20Deploys: 1, src20Deploys: 1,
    });
    const full = await BlocksRepository.$getBlockByHeight(HEIGHT);
    expect(full?.extras.ordpoolStats?.runes.runeMintActivity).toEqual([['840000:1', 2]]);

    // With every activity table renamed away, a query that reads one of them fails.
    const tables = ['rune_mint', 'brc20_mint', 'src20_mint', 'cat21_mint', 'rune_etch', 'brc20_deploy', 'src20_deploy'].map((t) => `ordpool_stats_${t}`);
    await DB.query(`RENAME TABLE ${tables.map((t) => `${t} TO ${t}_away`).join(', ')}`);
    try {
      const byHeight = await BlocksRepository.$getBlockByHeight(HEIGHT, false);
      const byHash = await BlocksRepository.$getBlockByHash(HASH, false);
      for (const slim of [byHeight, byHash]) {
        expect(slim?.id).toBe(full?.id);
        expect(slim?.height).toBe(full?.height);
        expect(slim?.extras.pool).toEqual(full?.extras.pool);
        expect(slim?.extras.ordpoolStats).toBeUndefined();
      }
      await expect(BlocksRepository.$getBlockByHeight(HEIGHT)).rejects.toThrow(/ordpool_stats_\w+' doesn't exist/);
    } finally {
      await DB.query(`RENAME TABLE ${tables.map((t) => `${t}_away TO ${t}`).join(', ')}`);
    }
  });
});
