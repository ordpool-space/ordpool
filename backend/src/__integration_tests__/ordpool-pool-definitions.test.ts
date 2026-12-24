import fs from 'fs';
import DB from '../database';
import logger from '../logger';
import poolsParser from '../api/pools-parser';
import poolsUpdater from '../tasks/pools-updater';
import { cleanupTestData, insertTestBlock, setupTestDatabase, waitForDatabase } from './test-helpers';

/**
 * The start with a bundled pool list, from the file to the pool of a stored
 * block, against MariaDB.
 */
const A = { id: 7001, name: 'A Pool', link: '', addresses: [] as string[], tags: ['/A Pool/'] };
const B = { id: 7002, name: 'B Pool', link: '', addresses: ['1BPoolAddressOfThisTest'], tags: ['/B (pool)+/'] };

const start = async (list: unknown[]): Promise<void> => {
  const read = jest.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(list));
  try { await poolsUpdater.loadBundledPools(); } finally { read.mockRestore(); }
};
const names = async (): Promise<string[]> => ((await DB.query('SELECT name FROM pools ORDER BY unique_id'))[0] as any[]).map((r) => r.name);
const poolOf = async (hash: string): Promise<string> =>
  ((await DB.query('SELECT p.name FROM blocks b JOIN pools p ON p.id = b.pool_id WHERE b.hash = ?', [hash]))[0] as any[])[0].name;
const block = async (n: number, pool: string, coinbase: string, addresses: string[] = []): Promise<string> => {
  const hash = String(n).padStart(64, '0');
  const [[{ id }]] = await DB.query('SELECT id FROM pools WHERE name = ?', [pool]) as any;
  await insertTestBlock({ height: 800000 + n, hash, poolId: id });
  await DB.query('UPDATE blocks SET coinbase_raw = ?, coinbase_addresses = ? WHERE hash = ?', [Buffer.from(coinbase).toString('hex'), JSON.stringify(addresses), hash]);
  return hash;
};

describe('the bundled pool list at the start', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);
  beforeEach(async () => { await cleanupTestData(); await DB.query('DELETE FROM pools'); });
  afterAll(async () => { await cleanupTestData(); await DB.query('DELETE FROM pools'); });

  test('an entry that is not usable is left out, and the other pools are stored', async () => {
    const err = jest.spyOn(logger, 'err').mockImplementation(() => undefined as any);
    try {
      await start([A, { ...A, id: 7003, name: undefined }, B]);
      expect(err).toHaveBeenCalledTimes(1);
    } finally { err.mockRestore(); }
    expect(await names()).toEqual(['Unknown', 'A Pool', 'B Pool']);
  });

  test('a corrected tag gives the blocks it no longer names back: to another pool, or to the unknown one', async () => {
    await start([{ ...A, tags: ['pool'] }, B]);
    const own = await block(1, 'A Pool', 'xx /A POOL/ yy');
    const ofB = await block(2, 'A Pool', 'some pool', [B.addresses[0]]);
    const ofNobody = await block(3, 'A Pool', 'some pool');

    await start([A, B]);
    expect([await poolOf(own), await poolOf(ofB), await poolOf(ofNobody)]).toEqual(['A Pool', 'B Pool', 'Unknown']);

    // A block of the unknown pool goes to the pool whose new tag names it.
    await start([{ ...A, tags: ['/A Pool/', 'some pool'] }, B]);
    expect(await poolOf(ofNobody)).toBe('A Pool');
  });

  test('a tag is a text: signs of a pattern stand for themselves, capitals do not count', async () => {
    await start([A, B]);
    const [pools] = await DB.query('SELECT id, unique_id AS uniqueId, name, addresses, regexes, slug FROM pools') as any;
    const match = (coinbase: string): string | undefined => poolsParser.matchBlockMiner(Buffer.from(coinbase).toString('hex'), [], pools)?.name;
    expect([match('..../b (POOL)+/..'), match('/B poolpool/'), match('/a pool/'), match('nobody')]).toEqual(['B Pool', undefined, 'A Pool', undefined]);
    // An unclosed bracket is a text like any other.
    expect(poolsParser.matchBlockMiner(Buffer.from('by (c').toString('hex'), [], [{ ...pools[1], regexes: '["(C"]' }])?.name).toBe(pools[1].name);
  });
});
