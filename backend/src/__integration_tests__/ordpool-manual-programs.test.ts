import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import DB from '../database';
import { cleanupTestData, insertTestBlock, insertTestPool, setupOrdpoolTestDatabase, waitForDatabase } from './test-helpers';

/**
 * The programs someone starts by hand, each one built and started as a process
 * of its own, the way it runs on the server. A program loads the modules in
 * another order than the backend service and than a test that imports its
 * functions, so only this shows whether it starts at all.
 *
 * The config is the one of the integration tests with the two settings that
 * matter for loading as they are in production: the backend is esplora, and
 * ESPLORA.MAX_BEHIND_TIP is not set.
 */
describe('programs started by hand (integration, built, own process)', () => {
  const BACKEND = path.join(__dirname, '../..');
  const TASKS = 'tasks/_ordpool';
  let build: string;

  /** What each program answers without any settings: its exit code and the start of what it says. */
  const WITHOUT_SETTINGS: Record<string, [number, string]> = {
    'backfill-arc4-missed-stamps': [1, 'refusing to run without EXECUTE=1'],
    'detect-arc4-missed-stamps': [1, 'Usage: START='],
    'detect-pre-first-inscription-height': [1, 'Usage: START='],
    'recalculate-blocks': [2, 'MODE is neither'],
    'recalculate-fee-rates': [2, 'MODE is neither dry-run nor write: undefined'],
  };

  function start(program: string, settings: Record<string, string> = {}): { code: number | null; out: string; err: string } {
    const { status, stdout, stderr } = spawnSync(process.execPath, [`${TASKS}/${program}.js`], {
      cwd: build, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(build, 'config.json'), ...settings },
    });
    return { code: status, out: stdout, err: stderr };
  }

  beforeAll(async () => {
    build = fs.mkdtempSync(path.join(os.tmpdir(), 'ordpool-programs-'));
    const tsc = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json', '--outDir', build], { cwd: BACKEND, encoding: 'utf8' });
    if (tsc.status !== 0) { throw new Error(tsc.stdout); }
    fs.symlinkSync(path.join(BACKEND, 'node_modules'), path.join(build, 'node_modules'));
    const config = JSON.parse(fs.readFileSync(process.env.MEMPOOL_CONFIG_FILE ?? path.join(BACKEND, 'mempool-config.test.json'), 'utf8'));
    config.MEMPOOL.BACKEND = 'esplora';
    delete config.ESPLORA.MAX_BEHIND_TIP;
    fs.writeFileSync(path.join(build, 'config.json'), JSON.stringify(config));
    await waitForDatabase();
    await setupOrdpoolTestDatabase();
    await cleanupTestData();
  }, 180_000);
  afterAll(async () => {
    fs.rmSync(build, { recursive: true, force: true });
    await cleanupTestData();
  });

  test('the list below names every program there is', () => {
    const programs = fs.readdirSync(path.join(BACKEND, 'src', TASKS))
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => fs.readFileSync(path.join(BACKEND, 'src', TASKS, f), 'utf8').includes('require.main === module'))
      .map((f) => f.replace('.ts', ''));
    expect(programs.sort()).toEqual(Object.keys(WITHOUT_SETTINGS).sort());
  });

  test.each(Object.entries(WITHOUT_SETTINGS))('%s loads, and without settings it says what it needs', (program, [code, says]) => {
    const { code: ended, out, err } = start(program);
    expect({ says: `${err}${out}`.slice(0, says.length), code: ended }).toEqual({ says, code });
  }, 90_000);

  test('recalculate-fee-rates works through a block in the database and ends by itself', async () => {
    const height = 981_527;
    const hash = height.toString(16).padStart(64, '0');
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await insertTestBlock({ height, hash, poolId, weight: 3_994_052, tx_count: 11, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
    await DB.query('UPDATE blocks SET median_fee = 0, avg_fee_rate = 0, fees = 552566 WHERE height = ?', [height]);
    const summary = Array.from({ length: 11 }, (_, i) => ({ txid: i.toString(16).padStart(64, 'a'), fee: i ? 25_000 : 0, vsize: i ? 100_000 : 100, value: 1, rate: i ? 0.25 : 0, flags: 0, time: 1 }));
    await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 2)', [height, hash, JSON.stringify(summary)]);
    // One minute, half a day away from now, so the run never meets its own daily pause.
    const hour = String((new Date().getUTCHours() + 12) % 24).padStart(2, '0');

    const { code, out, err } = start('recalculate-fee-rates', {
      MODE: 'dry-run', START: String(height), END: String(height), PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`,
    });
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain(`fee rates: block ${height} ${hash}: median 0 -> 0.25, average 0 -> ${552_566 / (3_994_052 / 4)}`);
    expect(out).toContain('fee rates: complete, 1 of 1 blocks');
  }, 90_000);
});
