import * as fs from 'fs';
import * as path from 'path';
import { OrdpoolTransactionFlags } from 'ordpool-parser';

import DB from '../database';
import logger from '../logger';
import { BroadcastLogDeps, recordBroadcast } from '../api/_ordpool/ordpool-broadcast-log';
import { setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

// A captured mainnet reveal with one text/plain inscription (vendored from
// ordpool-parser's testdata). electrs is the faked boundary here; the
// database is real.
const REVEAL_TXID = '430901147831e41111aced3895ee4b9742cf72ac3cffa132624bd38c551ef379';
const revealTx = () => JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../api/explorer/_ordpool/__fixtures__', `tx_${REVEAL_TXID}.json`), 'utf8'));
const UNREADABLE = 'd'.repeat(64);
// The same reveal with nLockTime 21: a CAT-21 mint, whose flag bit lies above
// bit 63, so the column must hold more than 64 bits.
const CAT21_TXID = 'e'.repeat(64);

const deps: BroadcastLogDeps = {
  fetchTx: async (txid) => {
    if (txid === REVEAL_TXID) { return revealTx(); }
    if (txid === CAT21_TXID) { return { ...revealTx(), txid: CAT21_TXID, locktime: 21 }; }
    throw new Error(`electrs /tx/${txid} answered 404`);
  },
  query: (sql, params) => DB.query(sql, params),
};

type Row = { txid: string; first_accepted_at: Date; endpoint: string; origin: string | null; inscription_count: number | null; ordpool_flags: string | null };

async function rows(): Promise<Row[]> {
  const [r] = await DB.query('SELECT txid, first_accepted_at, endpoint, origin, inscription_count, CAST(ordpool_flags AS CHAR) AS ordpool_flags FROM ordpool_broadcast_txs ORDER BY txid') as unknown as [Row[]];
  return r;
}

describe('ordpool_broadcast_txs (integration, live MariaDB)', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await DB.query('DELETE FROM ordpool_broadcast_txs');
  });

  test('the migration creates the table with exactly these columns and no IP or raw-transaction column', async () => {
    const [cols] = await DB.query(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = 'mempool_test' AND TABLE_NAME = 'ordpool_broadcast_txs' ORDER BY ORDINAL_POSITION`) as any;
    expect(cols.map((c: any) => [c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE])).toEqual([
      ['txid', 'char(64)', 'NO'],
      ['first_accepted_at', 'datetime', 'NO'],
      ['endpoint', "enum('tx','package')", 'NO'],
      ['origin', 'varchar(255)', 'YES'],
      ['inscription_count', 'int(10) unsigned', 'YES'],
      ['ordpool_flags', 'decimal(39,0)', 'YES'],
    ]);
  });

  test('a recorded broadcast is one row with its endpoint, origin and parser traits', async () => {
    await recordBroadcast(deps, 'package', 'https://ordpool.space', [REVEAL_TXID]);
    const [row] = await rows();
    expect([row.txid, row.endpoint, row.origin, row.inscription_count]).toEqual([REVEAL_TXID, 'package', 'https://ordpool.space', 1]);
    expect(BigInt(row.ordpool_flags as string) & OrdpoolTransactionFlags.ordpool_inscription_mint).toBe(OrdpoolTransactionFlags.ordpool_inscription_mint);
    expect(row.first_accepted_at).toBeInstanceOf(Date);
  });

  test('flag bits above bit 63 (the CAT-21 mint bit) are stored whole', async () => {
    expect(OrdpoolTransactionFlags.ordpool_cat21_mint > (1n << 63n)).toBe(true);
    const err = jest.spyOn(logger, 'err');
    try {
      await recordBroadcast(deps, 'tx', 'https://ordpool.space', [CAT21_TXID]);
      expect(err).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
    const [row] = await rows();
    expect(row.txid).toBe(CAT21_TXID);
    const flags = BigInt(row.ordpool_flags as string);
    expect(flags & OrdpoolTransactionFlags.ordpool_cat21_mint).toBe(OrdpoolTransactionFlags.ordpool_cat21_mint);
    expect(flags & OrdpoolTransactionFlags.ordpool_inscription_mint).toBe(OrdpoolTransactionFlags.ordpool_inscription_mint);
  });

  test('sending the same transaction again keeps one row, as first recorded', async () => {
    await recordBroadcast(deps, 'package', 'https://ordpool.space', [REVEAL_TXID]);
    const [first] = await rows();
    await new Promise((r) => setTimeout(r, 1100)); // DATETIME has second resolution
    const err = jest.spyOn(logger, 'err');
    try {
      await recordBroadcast(deps, 'tx', 'https://cat21.space', [REVEAL_TXID]);
      // Idempotent, not a swallowed duplicate-key error.
      expect(err).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toEqual(first);
  });

  test('a transaction whose traits cannot be read is stored with NULL traits', async () => {
    await recordBroadcast(deps, 'tx', undefined, [UNREADABLE]);
    expect(await rows()).toEqual([expect.objectContaining({ txid: UNREADABLE, endpoint: 'tx', origin: null, inscription_count: null, ordpool_flags: null })]);
  });

  test('with the table gone the call still resolves and logs the failure', async () => {
    const err = jest.spyOn(logger, 'err').mockImplementation(() => undefined);
    await DB.query('RENAME TABLE ordpool_broadcast_txs TO ordpool_broadcast_txs_away');
    try {
      await expect(recordBroadcast(deps, 'tx', undefined, [REVEAL_TXID])).resolves.toBeUndefined();
      expect(err).toHaveBeenCalledWith(expect.stringContaining(`could not record ${REVEAL_TXID}`), 'Ordpool');
    } finally {
      await DB.query('RENAME TABLE ordpool_broadcast_txs_away TO ordpool_broadcast_txs');
      err.mockRestore();
    }
  });
});
