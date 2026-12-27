/**
 * @test-kind e2e
 * Real:   the program recalculate-nonstandard of the backend built from this checkout, run against the slot's rbitcoin and MariaDB (SDK consumer-environment); an anchor output that is created and spent on the regtest chain
 * Faked:  the stored block: its height and hash are made up, because the rule for anchor outputs depends on mainnet heights that regtest never reaches; the transactions in it are real
 * Proves: the program reads the marked transactions from rbitcoin, takes the mark off the one that spends an anchor output, leaves an ordinary transaction and one rbitcoin does not know as they are, and names each case in its counts
 */
import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mineBlocks, rpc, rpcRawTransaction, waitForEsploraSync } from 'ordpool-sdk/e2e';

const WALLET = '-rpcwallet=ordpool-e2e';
const BACKEND = path.join(__dirname, '../../../backend');
/** A database of its own: the running backend never sees the made-up block. */
const DATABASE = 'nonstandard_e2e';
const HEIGHT = 981_800;
const HASH = HEIGHT.toString(16).padStart(64, '0');
/** Bit 5 of the flags, "non-standard", and the bit of a version 2 transaction. */
const [MARK, V2] = [32, 4];

/** Run SQL in the slot's MariaDB as root; tab-separated rows. */
function sql(statement: string): string[][] {
  const prefix = process.env.E2E_PREFIX;
  if (!prefix) { throw new Error('E2E_PREFIX is not set: run inside a stack slot (ordpool-sdk scripts/e2e-slots.mjs)'); }
  const out = execFileSync('docker', ['exec', `${prefix}-consumer-mariadb`, 'mariadb', '-uroot', '-pordpool', '-N', '-B', '-r', '-e', statement], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
}

test('the mark goes from a real anchor spend and from nothing else', async () => {
  const anchorAddress: string = JSON.parse(rpc('decodescript', '51024e73')).address;
  const funding = rpc(WALLET, 'sendtoaddress', anchorAddress, '0.00002');
  const anchor = rpcRawTransaction(funding).vout.find((o) => o.scriptPubKey.hex === '51024e73');
  if (!anchor) { throw new Error(`${funding} has no anchor output`); }
  const spend = rpc('sendrawtransaction', rpc('createrawtransaction', JSON.stringify([{ txid: funding, vout: anchor.n }]), JSON.stringify([{ [rpc(WALLET, 'getnewaddress', '', 'bech32')]: '0.00001' }])));
  await waitForEsploraSync(mineBlocks(1));

  const unknown = 'ab'.repeat(32);
  const textWith = (flagsOfSpend: number): string => JSON.stringify([[spend, flagsOfSpend], [funding, V2 | MARK], [unknown, V2 | MARK]]
    .map(([txid, flags]) => ({ txid, fee: 1000, vsize: 82, value: 1000, rate: 12.195, flags: `${flags}`, time: 1 })));
  sql(`CREATE OR REPLACE DATABASE ${DATABASE}; GRANT ALL ON ${DATABASE}.* TO 'mempool'@'%';
    CREATE TABLE ${DATABASE}.blocks LIKE mempool.blocks; CREATE TABLE ${DATABASE}.blocks_summaries LIKE mempool.blocks_summaries;
    SET SESSION sql_mode = '';
    INSERT INTO ${DATABASE}.blocks (height, hash, fee_span, stale) VALUES (${HEIGHT}, '${HASH}', '[]', 0);
    INSERT INTO ${DATABASE}.blocks_summaries (height, id, transactions, version) VALUES (${HEIGHT}, '${HASH}', '${textWith(V2 | MARK)}', 6)`);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nonstandard-e2e-'));
  try {
    const config = JSON.parse(fs.readFileSync(path.join(BACKEND, 'broadcast-log-e2e.config.json'), 'utf8'));
    config.DATABASE.DATABASE = DATABASE;
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    // One minute, half a day away from now, so the run never meets its own daily pause.
    const hour = String((new Date().getUTCHours() + 12) % 24).padStart(2, '0');
    const { status, stdout, stderr } = spawnSync(process.execPath, ['tasks/_ordpool/recalculate-nonstandard.js'], {
      cwd: path.join(BACKEND, 'dist'), encoding: 'utf8', timeout: 60_000,
      env: {
        PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'), MODE: 'write', TEMPLATES: 'no', FLAG_LOG: path.join(folder, 'marks.ndjson'),
        START: `${HEIGHT}`, END: `${HEIGHT}`, PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`, MIN_FREE_GB: '0', DISK_PATH: '/',
      },
    });
    expect(stdout, stderr).toContain(`block ${HEIGHT} ${HASH}: 3 of 3 marked, 1 cleared, 0 non-standard, 1 standard for another reason, 1 unknown to the node`);
    expect(status).toBe(0);
    expect(sql(`SELECT transactions, version FROM ${DATABASE}.blocks_summaries`)).toEqual([[textWith(V2), '6']]);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
    sql(`DROP DATABASE ${DATABASE}`);
  }
});
