import config from '../config';
import ordpoolOtsPoller from '../api/ordpool-ots-poller';
import ordpoolOtsRepository from '../repositories/OrdpoolOtsRepository';
import { cleanupOrdpoolStats, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * The fee repair end to end against MariaDB: a confirmed row stored with fee 0
 * is reread from its transaction and leaves the fee-0 set. Production showed
 * 11 ticks of "repaired 50" while 304 catallaxy rows stayed at fee 0
 * (2026-12-09), so this pins the whole path, poller plus repository, not
 * each half alone. electrs is the only fake, in its /tx response shape
 * (live 161a45be..6c3a: fee 182, weight 609, one input, change + OP_RETURN).
 */
const TXID = '161a45be13beaa055378bd5c11a384aed392b7294ff5739a8ab8c4ba89786c3a';
const ROOT = '0fc483b316c7f942ca127f58aa2af15ceb084c7204bb63b5841d7d29be98c54f';

function electrsWith(fee: number): typeof fetch {
  const url = `${config.ESPLORA.REST_API_URL.replace(/\/$/, '')}/tx/${TXID}`;
  return (async (input: any) => {
    if ((typeof input === 'string' ? input : input.url) !== url) throw new Error(`unexpected ${input}`);
    return new Response(JSON.stringify({
      txid: TXID, fee, weight: 609, status: { confirmed: true, block_hash: '0'.repeat(64), block_height: 979320, block_time: 1796757557 },
      vin: [{ txid: 'aa'.repeat(32) }],
      vout: [{ value: 9194, scriptpubkey: '0014' + '11'.repeat(20) }, { value: 0, scriptpubkey: '6a20' + ROOT }],
    }));
  }) as any;
}

describe('OTS fee repair against MariaDB', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupOrdpoolStats();
    await ordpoolOtsRepository.upsertConfirmed({
      txid: TXID, calendar: 'catallaxy', merkleRoot: ROOT,
      blockhash: '0'.repeat(64), blockheight: 979320, blocktime: 1796757557, fee: 0, feerate: '0.00',
    });
  });

  it('a fee-0 row is rewritten from its transaction and leaves the fee-0 set', async () => {
    ordpoolOtsPoller.setFetch(electrsWith(182));
    await expect(ordpoolOtsRepository.getConfirmedZeroFeeRows(50)).resolves.toEqual([{ blockheight: 979320, txid: TXID }]);

    await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 1, skipped: 0 });

    const row = await ordpoolOtsRepository.getByTxid(TXID);
    expect([row!.fee, row!.feerate]).toEqual([182, '1.20']);
    await expect(ordpoolOtsRepository.getConfirmedZeroFeeRows(50)).resolves.toEqual([]);
    await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 0, skipped: 0 });
  });

  it('a commit electrs reports with fee 0 stays in the set and is not counted as repaired', async () => {
    ordpoolOtsPoller.setFetch(electrsWith(0));
    await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 0, skipped: 1 });
    await expect(ordpoolOtsRepository.getConfirmedZeroFeeRows(50)).resolves.toEqual([{ blockheight: 979320, txid: TXID }]);
  });
});
