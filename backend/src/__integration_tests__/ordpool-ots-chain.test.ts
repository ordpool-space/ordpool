import config from '../config';
import DB from '../database';
import ordpoolOtsPoller from '../api/ordpool-ots-poller';
import ordpoolOtsRepository from '../repositories/OrdpoolOtsRepository';
import ordpoolStatsDaily from '../api/explorer/_ordpool/ordpool-stats-daily';
import { cleanupOrdpoolStats, cleanupTestData, insertTestBlock, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * After a reorganisation, from the stored row to the daily count, against
 * MariaDB. electrs is the only fake, in its /tx response shape.
 */
const HEIGHT = 966500;
const hash = (n: number): string => n.toString(16).padStart(64, '0');
const txid = (c: string): string => c.repeat(64);
const day = (d: number, h = 12): Date => new Date(Date.UTC(2025, 5, d, h));
const seconds = (date: Date): number => date.getTime() / 1000;

const STALE = hash(1), SAME_HEIGHT = hash(2), LATER = hash(3), KEPT = hash(4);

/** What electrs says of a transaction: its block, `null` for unconfirmed, or a status code. */
function electrs(byTxid: Record<string, { hash: string; height: number; time: number } | null | number>): typeof fetch {
  return (async (input: any) => {
    const id = String(input).slice(`${config.ESPLORA.REST_API_URL.replace(/\/$/, '')}/tx/`.length);
    const answer = byTxid[id];
    if (answer === undefined) { throw new Error(`connection refused: ${input}`); }
    if (typeof answer === 'number') { return new Response('', { status: answer }); }
    return new Response(JSON.stringify({
      txid: id, status: answer ? { confirmed: true, block_hash: answer.hash, block_height: answer.height, block_time: answer.time } : { confirmed: false },
    }));
  }) as any;
}
const record = (id: string, blockhash: string, blockheight: number, blocktime: number): Promise<void> =>
  ordpoolOtsRepository.upsertConfirmed({ txid: id, calendar: 'alice', merkleRoot: 'ab'.repeat(32), blockhash, blockheight, blocktime, fee: 159, feerate: '0.68' });
const daily = async (): Promise<Record<string, number>> => Object.fromEntries(
  ((await DB.query("SELECT DATE_FORMAT(`day`, '%Y-%m-%d') AS d, count FROM ordpool_stats_ots_daily ORDER BY d"))[0] as any[]).map((r) => [r.d, Number(r.count)]));

describe('calendar commits after a reorganisation, against MariaDB', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);
  const clean = async (): Promise<void> => {
    await cleanupOrdpoolStats();
    await cleanupTestData();
    await DB.query('DELETE FROM ordpool_stats_ots_daily');
  };
  beforeEach(async () => {
    await clean();
    await insertTestBlock({ height: HEIGHT, hash: STALE, blockTimestamp: day(10) });
    await insertTestBlock({ height: HEIGHT - 1, hash: KEPT, blockTimestamp: day(10, 11) });
    await record(txid('a'), STALE, HEIGHT, seconds(day(10)));
    await record(txid('b'), STALE, HEIGHT, seconds(day(10)));
    await record(txid('c'), KEPT, HEIGHT - 1, seconds(day(10, 11)));
    // The daily counts as they stood before the reorganisation.
    await ordpoolStatsDaily.refreshAll();
    expect(await daily()).toEqual({ '2025-06-10': 3 });
    await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [STALE]);
    await insertTestBlock({ height: HEIGHT, hash: SAME_HEIGHT, blockTimestamp: day(10, 13) });
    await insertTestBlock({ height: HEIGHT + 2, hash: LATER, blockTimestamp: day(11, 1) });
  });
  afterAll(clean);

  it('a row follows its transaction to another block at the same height or a later one, and the days are counted anew', async () => {
    ordpoolOtsPoller.setFetch(electrs({
      [txid('a')]: { hash: SAME_HEIGHT, height: HEIGHT, time: seconds(day(10, 13)) },
      [txid('b')]: { hash: LATER, height: HEIGHT + 2, time: seconds(day(11, 1)) },
    }));
    await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 2, unconfirmed: 0 });

    expect(await ordpoolOtsRepository.getByTxid(txid('a'))).toMatchObject({ blockhash: SAME_HEIGHT, blockheight: HEIGHT, blocktime: seconds(day(10, 13)), fee: 159, feerate: '0.68' });
    expect(await ordpoolOtsRepository.getByTxid(txid('b'))).toMatchObject({ blockhash: LATER, blockheight: HEIGHT + 2, blocktime: seconds(day(11, 1)) });
    expect(await daily()).toEqual({ '2025-06-10': 2, '2025-06-11': 1 });
    await expect(ordpoolOtsRepository.getConfirmedOutsideChain(50)).resolves.toEqual([]);
  });

  it('a row whose transaction is in no block any more is unconfirmed', async () => {
    // A 404 for a block we do not know at all proves nothing: that row stays.
    await record(txid('d'), hash(99), HEIGHT, seconds(day(10)));
    ordpoolOtsPoller.setFetch(electrs({ [txid('a')]: null, [txid('b')]: 404, [txid('d')]: 404 }));
    await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 2 });
    for (const id of [txid('a'), txid('b')]) {
      expect(await ordpoolOtsRepository.getByTxid(id)).toMatchObject({ confirmedAt: null, blockhash: null, blockheight: null, blocktime: null, fee: null, feerate: null });
    }
    expect(await ordpoolOtsRepository.getByTxid(txid('d'))).toMatchObject({ blockhash: hash(99), fee: 159 });
    expect(await daily()).toEqual({ '2025-06-10': 1 });
  });

  it('a day that loses its only commit has no count left', async () => {
    const alone = hash(5);
    await insertTestBlock({ height: HEIGHT - 900, hash: alone, blockTimestamp: day(4) });
    await record(txid('d'), alone, HEIGHT - 900, seconds(day(4)));
    await DB.query('DELETE FROM ordpool_stats_ots_daily');
    await ordpoolStatsDaily.refreshAll();
    expect(await daily()).toEqual({ '2025-06-04': 1, '2025-06-10': 1 });
    await DB.query('UPDATE blocks SET stale = 1 WHERE hash = ?', [alone]);
    ordpoolOtsPoller.setFetch(electrs({ [txid('d')]: null }));
    await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 1 });
    expect(await daily()).toEqual({ '2025-06-10': 1 });
  });

  it('nothing changes while electrs does not answer', async () => {
    const before = await Promise.all([txid('a'), txid('b')].map((id) => ordpoolOtsRepository.getByTxid(id)));
    ordpoolOtsPoller.setFetch(electrs({ [txid('a')]: 503 }));
    await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 0 });
    expect(await Promise.all([txid('a'), txid('b')].map((id) => ordpoolOtsRepository.getByTxid(id)))).toEqual(before);
    expect(await daily()).toEqual({ '2025-06-10': 3 });
  });

  it('finds the rows of stale and unknown blocks and of a wrong height, in batches', async () => {
    await record(txid('d'), hash(99), HEIGHT, seconds(day(10)));
    await record(txid('e'), KEPT, HEIGHT, seconds(day(10)));
    await ordpoolOtsRepository.upsertPending({ txid: txid('f'), calendar: 'alice', merkleRoot: 'ab'.repeat(32) });
    const first = await ordpoolOtsRepository.getConfirmedOutsideChain(2);
    expect(first).toEqual([{ txid: txid('a'), blockhash: STALE, stale: true }, { txid: txid('b'), blockhash: STALE, stale: true }]);
    await expect(ordpoolOtsRepository.getConfirmedOutsideChain(50, first[1].txid)).resolves.toEqual([
      { txid: txid('d'), blockhash: hash(99), stale: false }, { txid: txid('e'), blockhash: KEPT, stale: false },
    ]);
  });

  it('a row that names another block by now is left alone', async () => {
    await expect(ordpoolOtsRepository.moveToBlock(txid('a'), KEPT, null)).resolves.toBe(false);
    await expect(ordpoolOtsRepository.moveToBlock(txid('a'), KEPT, { blockhash: LATER, blockheight: HEIGHT + 2, blocktime: 1 })).resolves.toBe(false);
    expect(await ordpoolOtsRepository.getByTxid(txid('a'))).toMatchObject({ blockhash: STALE });
    expect(await daily()).toEqual({ '2025-06-10': 3 });
  });
});
