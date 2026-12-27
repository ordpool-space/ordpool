import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const BACKEND = path.join(__dirname, '../../../backend');
/** Bit 5 of the flags, "non-standard", and the bit of a version 2 transaction. */
export const [MARK, V2] = [32, 4];

/** Run SQL in the slot's MariaDB as root; tab-separated rows. */
export function sql(statement: string): string[][] {
  const prefix = process.env.E2E_PREFIX;
  if (!prefix) { throw new Error('E2E_PREFIX is not set: run inside a stack slot (ordpool-sdk scripts/e2e-slots.mjs)'); }
  const out = execFileSync('docker', ['exec', `${prefix}-consumer-mariadb`, 'mariadb', '-uroot', '-pordpool', '-N', '-B', '-r', '-e', statement], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
}

/** The stored summary of a block that holds these transactions with these flags. */
export const summaryOf = (transactions: [txid: string, flags: number][]): string =>
  JSON.stringify(transactions.map(([txid, flags]) => ({ txid, fee: 1000, vsize: 82, value: 1000, rate: 12.195, flags: `${flags}`, time: 1 })));

/**
 * Runs a program of the built backend that changes marks over one stored block,
 * in a database of its own: the running backend never sees that block.
 */
export function runOverBlock(program: string, block: { height: number; hash: string; summary: string }, settings: Record<string, string | undefined>): { status: number | null; stdout: string; stderr: string; stored: string[][] } {
  const database = `${program.replace(/-/g, '_')}_e2e`;
  sql(`CREATE OR REPLACE DATABASE ${database}; GRANT ALL ON ${database}.* TO 'mempool'@'%';
    CREATE TABLE ${database}.blocks LIKE mempool.blocks; CREATE TABLE ${database}.blocks_summaries LIKE mempool.blocks_summaries;
    SET SESSION sql_mode = '';
    INSERT INTO ${database}.blocks (height, hash, fee_span, stale) VALUES (${block.height}, '${block.hash}', '[]', 0);
    INSERT INTO ${database}.blocks_summaries (height, id, transactions, version) VALUES (${block.height}, '${block.hash}', '${block.summary}', 6)`);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'marks-e2e-'));
  try {
    const config = JSON.parse(fs.readFileSync(path.join(BACKEND, 'broadcast-log-e2e.config.json'), 'utf8'));
    config.DATABASE.DATABASE = database;
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    // One minute, half a day away from now, so the run never meets its own daily pause.
    const hour = String((new Date().getUTCHours() + 12) % 24).padStart(2, '0');
    const { status, stdout, stderr } = spawnSync(process.execPath, [`tasks/_ordpool/${program}.js`], {
      cwd: path.join(BACKEND, 'dist'), encoding: 'utf8', timeout: 60_000,
      env: {
        PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'), MODE: 'write', FLAG_LOG: path.join(folder, 'marks.ndjson'),
        START: `${block.height}`, END: `${block.height}`, PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`, MIN_FREE_GB: '0', DISK_PATH: '/', ...settings,
      },
    });
    return { status, stdout, stderr, stored: sql(`SELECT transactions, version FROM ${database}.blocks_summaries`) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
    sql(`DROP DATABASE ${database}`);
  }
}
