import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { Common } from '../api/common';
import bitcoinClient from '../api/bitcoin/bitcoin-client';
import transactionUtils from '../api/transaction-utils';
import DB from '../database';
import { TransactionFlags } from '../mempool.interfaces';
import { nodeSources } from '../tasks/_ordpool/node-sources';
import { ANCHOR_SPEND_HEIGHT, anchorSpend } from './nonstandard-fixtures';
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
    'recalculate-fee-rates': [2, 'MODE is neither compare nor dry-run nor write: undefined'],
    'recalculate-nonstandard': [2, 'MODE is neither dry-run nor write: undefined'],
    'recalculate-static-flags': [2, 'MODE is neither compare nor dry-run nor write: undefined'],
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

    const asked: unknown[] = [];
    const bitcoind = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => body += chunk).on('end', () => {
        const { id, method, params } = JSON.parse(body);
        asked.push([method, params]);
        res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ id, error: null, result: { avgfeerate: 0, total_weight: 3_991_944, totalfee: 552_566 } }));
      });
    });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bitcoind-'));
    try {
      await new Promise<void>((resolve) => bitcoind.listen(0, '127.0.0.1', resolve));
      const config = JSON.parse(fs.readFileSync(path.join(build, 'config.json'), 'utf8'));
      Object.assign(config.CORE_RPC, { HOST: '127.0.0.1', PORT: (bitcoind.address() as AddressInfo).port });
      fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
      // Not spawnSync: the node answers from this process.
      const child = spawn(process.execPath, [`${TASKS}/recalculate-fee-rates.js`], { cwd: build, timeout: 60_000, env: {
        PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'), MODE: 'dry-run', RATES: 'median-and-average',
        START: String(height), END: String(height), PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`,
      } });
      let [out, err] = ['', ''];
      child.stdout.on('data', (chunk) => out += chunk);
      child.stderr.on('data', (chunk) => err += chunk);
      const code = await new Promise((resolve) => child.on('close', resolve));
      expect({ code, err }).toEqual({ code: 0, err: '' });
      expect(out).toContain(`fee rates: block ${height} ${hash}: median 0 -> 0.25, average 0 -> ${552_566 / (3_991_944 / 4)}`);
      expect(out).toContain('fee rates: complete, 1 of 1 blocks');
      expect(asked).toEqual([['getblockstats', [hash, ['avgfeerate', 'total_weight', 'totalfee']]]]);
    } finally {
      await new Promise((resolve) => bitcoind.close(resolve));
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }, 90_000);

  test('recalculate-static-flags with SOURCE=bitcoind asks bitcoind for one block after the other, and the esplora server for nothing; HEIGHTS_FILE and the way back', async () => {
    const { block } = require('../__tests__/api/test-data/core-block-every-script.json');
    const heights = [981_701, 981_702, 981_703];
    const hashes = heights.map((height) => height.toString(16).padStart(64, '0'));
    jest.spyOn(bitcoinClient, 'getBlock').mockImplementation(async () => structuredClone(block));
    const txs = await nodeSources('bitcoind').readBlockTransactions(hashes[0]);
    jest.restoreAllMocks();
    await cleanupTestData();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    for (const [i, height] of heights.entries()) {
      await insertTestBlock({ height, hash: hashes[i], poolId, weight: 3_994_052, tx_count: txs.length, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
      const summary = txs.map((tx) => ({ txid: tx.txid, fee: 1, vsize: 80, value: 256, rate: 0.0125, flags: `${Common.setStaticFlags(transactionUtils.extendMempoolTransaction(tx), 0n, height)}`, time: 1 }));
      await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 6)', [height, hashes[i], JSON.stringify(summary)]);
    }

    const asked: unknown[] = [];
    let [open, most, versions] = [0, 0, 0];
    const bitcoind = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => body += chunk).on('end', () => {
        const { id, method, params } = JSON.parse(body);
        const answer = (result: object): unknown => res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ id, error: null, result }));
        // backend-info asks for the version once when it is loaded.
        if (method === 'getnetworkinfo') { versions++; answer({ version: 300200, subversion: '/Satoshi:30.2.0/' }); return; }
        if (method === 'getblockchaininfo') { answer({ bestblockhash: hashes[2], blocks: heights[2] }); return; }
        asked.push([method, params]);
        most = Math.max(most, ++open);
        setTimeout(() => { open--; answer(block); }, 50);
      });
    });
    let esploraRequests = 0;
    const esplora = http.createServer((_req, res) => { esploraRequests++; res.statusCode = 503; res.end('not ready'); });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bitcoind-'));
    try {
      for (const server of [bitcoind, esplora]) { await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)); }
      const [corePort, esploraPort] = [bitcoind, esplora].map((server) => (server.address() as AddressInfo).port);
      const config = JSON.parse(fs.readFileSync(path.join(build, 'config.json'), 'utf8'));
      Object.assign(config.CORE_RPC, { HOST: '127.0.0.1', PORT: corePort });
      Object.assign(config.ESPLORA, { REST_API_URL: `http://127.0.0.1:${esploraPort}`, READYZ_URL: `http://127.0.0.1:${esploraPort}/readyz` });
      fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
      const hour = String((new Date().getUTCHours() + 12) % 24).padStart(2, '0');
      const run = async (program: string, settings: Record<string, string>): Promise<{ code: unknown; said: string }> => {
        const child = spawn(process.execPath, [`${TASKS}/${program}.js`], { cwd: build, timeout: 60_000, env: {
          PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'), PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`, MIN_FREE_GB: '0', DISK_PATH: '/', ...settings,
        } });
        let said = '';
        child.stdout.on('data', (chunk) => said += chunk);
        child.stderr.on('data', (chunk) => said += chunk);
        return { code: await new Promise((resolve) => child.on('close', resolve)), said };
      };
      const { code, said } = await run('recalculate-static-flags', { MODE: 'compare', SAMPLE: 'all', SOURCE: 'bitcoind', START: `${heights[0]}`, END: `${heights[2]}` });
      expect(said).toContain('3 blocks, blocks_summaries, transactions from bitcoind, pause');
      expect(said).toContain(`complete, 3 of 3 blocks, the last one ${heights[2]}, {"transactions":${3 * txs.length},"changedRows":0,"unchangedRows":3,`);
      expect({ code, asked, most, versions, esploraRequests }).toEqual({ code: 0, versions: 1, asked: hashes.map((hash) => ['getblock', [hash, 3]]), most: 1, esploraRequests: 0 });

      // A block below the first inscription, stored without its neighbours, whose third transaction lacks the mark "non-standard".
      const early = 400_000;
      const hash = early.toString(16).padStart(64, '0');
      const summaryAt = (missing: bigint): string => JSON.stringify(txs.map((tx, i) => ({
        txid: tx.txid, fee: 1, vsize: 80, value: 256, rate: 0.0125, flags: `${Common.setStaticFlags(transactionUtils.extendMempoolTransaction(tx), 0n, early) & ~(i === 2 ? missing : 0n)}`, time: 1,
      })));
      await insertTestBlock({ height: early, hash, poolId, weight: 3_994_052, tx_count: txs.length, blockTimestamp: new Date('2016-02-25T00:00:00Z') });
      await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 6)', [early, hash, summaryAt(TransactionFlags.nonstandard)]);
      await DB.query('INSERT INTO ordpool_stats_skipped (hash, height, last_error) VALUES (?, ?, ?)', [hashes[2], heights[2], 'test']);
      const textOfEarly = async (): Promise<string> => ((await DB.query('SELECT transactions FROM blocks_summaries WHERE id = ?', [hash]))[0] as { transactions: string }[])[0].transactions;
      const [list, log] = ['heights.txt', 'flags.ndjson'].map((name) => path.join(folder, name));
      const range = { START: '0', END: `${heights[2]}` };
      fs.writeFileSync(list, `${early}\n`);
      asked.length = 0;
      const written = await run('recalculate-static-flags', { MODE: 'write', BITS: 'nonstandard', SOURCE: 'bitcoind', HEIGHTS_FILE: list, FLAG_LOG: log, ...range });
      expect(written).toEqual({ code: 0, said: expect.stringContaining(`complete, 1 of 1 blocks, the last one ${early}`) });
      expect({ asked, esploraRequests }).toEqual({ asked: [['getblock', [hash, 3]]], esploraRequests: 0 });
      expect(summaryAt(0n)).not.toBe(summaryAt(TransactionFlags.nonstandard));
      expect(await textOfEarly()).toBe(summaryAt(0n));
      const back = await run('recalculate-blocks', { MODE: 'write', KIND: 'flags-undo', FLAG_LOG: log, ...range });
      expect(back).toEqual({ code: 0, said: expect.stringContaining('1 restored, 0 skipped') });
      expect(await textOfEarly()).toBe(summaryAt(TransactionFlags.nonstandard));

      // What HEIGHTS_FILE holds is read before anything else.
      fs.writeFileSync(list, `${early}\n${early}\n`);
      const refused = await run('recalculate-static-flags', { MODE: 'write', BITS: 'nonstandard', HEIGHTS_FILE: list, FLAG_LOG: `${log}2`, ...range });
      expect(refused).toEqual({ code: 2, said: expect.stringMatching(/^line 2 of HEIGHTS_FILE names 400000 a second time\nUsage: /) });
      expect(fs.existsSync(`${log}2`)).toBe(false);
    } finally {
      await DB.query('DELETE FROM ordpool_stats_skipped WHERE hash = ?', [hashes[2]]);
      await Promise.all([bitcoind, esplora].map((server) => new Promise((resolve) => server.close(resolve))));
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }, 180_000);

  // As in production: esplora is rbitcoin on a unix socket, and its /readyz says when it may be asked.
  test.each([
    ['works through a block and logs it', 200, 'ok\n'],
    ['ends without asking while the node is not ready', 503, 'not ready: mempool not yet checked against the peer\n'],
  ])('recalculate-nonstandard %s', async (_what, status, answer) => {
    const hash = ANCHOR_SPEND_HEIGHT.toString(16).padStart(64, '0');
    await cleanupTestData();
    const poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
    await insertTestBlock({ height: ANCHOR_SPEND_HEIGHT, hash, poolId, weight: 3_994_052, tx_count: 1, blockTimestamp: new Date('2026-12-20T00:00:00Z') });
    const tx = anchorSpend();
    const [clean, marked] = [TransactionFlags.v2, TransactionFlags.v2 | TransactionFlags.nonstandard].map((flags) => `${flags}`);
    const textWith = (flags: string): string => JSON.stringify([{ txid: tx.txid, fee: 1, vsize: 80, value: 256, rate: 0.0125, flags, time: 1 }]);
    await DB.query('INSERT INTO blocks_summaries (height, id, transactions, version) VALUES (?, ?, ?, 6)', [ANCHOR_SPEND_HEIGHT, hash, textWith(marked)]);

    const requests: string[] = [];
    const esplora = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => body += chunk).on('end', () => {
        requests.push(`${req.method} ${req.url} ${body}`);
        res.setHeader('Content-Type', 'application/json').end(JSON.stringify([tx]));
      });
    });
    const health = http.createServer((_req, res) => { res.statusCode = status; res.end(answer); });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'esplora-'));
    const socket = path.join(folder, 's');
    const log = path.join(folder, 'marks.ndjson');
    try {
      await new Promise<void>((resolve) => esplora.listen(socket, resolve));
      await new Promise<void>((resolve) => health.listen(0, '127.0.0.1', resolve));
      const config = JSON.parse(fs.readFileSync(path.join(build, 'config.json'), 'utf8'));
      Object.assign(config.ESPLORA, { UNIX_SOCKET_PATH: socket, READYZ_URL: `http://127.0.0.1:${(health.address() as AddressInfo).port}/readyz` });
      fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
      const hour = String((new Date().getUTCHours() + 12) % 24).padStart(2, '0');
      // Not spawnSync: the two servers answer from this process.
      const child = spawn(process.execPath, [`${TASKS}/recalculate-nonstandard.js`], { cwd: build, timeout: 60_000, env: {
        PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json'), MODE: 'write', TEMPLATES: 'yes', FLAG_LOG: log,
        START: `${ANCHOR_SPEND_HEIGHT}`, END: `${ANCHOR_SPEND_HEIGHT}`, PAUSE_MS: '0', PAUSE_FROM: `${hour}:00`, PAUSE_TO: `${hour}:01`, MIN_FREE_GB: '0', DISK_PATH: '/',
      } });
      let said = '';
      child.stdout.on('data', (chunk) => said += chunk);
      child.stderr.on('data', (chunk) => said += chunk);
      const code = await new Promise((resolve) => child.on('close', resolve));
      const [rows] = await DB.query('SELECT transactions, version FROM blocks_summaries WHERE id = ?', [hash]);
      if (status === 200) {
        expect(said).toContain('non-standard: complete, 1 of 1 blocks');
        expect({ code, rows, requests }).toEqual({ code: 0, rows: [{ transactions: textWith(clean), version: 6 }], requests: [`POST /internal/txs ["${tx.txid}"]`] });
        expect(JSON.parse(fs.readFileSync(log, 'utf8'))).toMatchObject({ height: ANCHOR_SPEND_HEIGHT, hash, changes: [[tx.txid, marked, clean]] });
      } else {
        expect(said).toContain(`the esplora server is not ready: ${answer.trim()}`);
        expect({ code, rows, requests, log: fs.readFileSync(log, 'utf8') }).toEqual({ code: 1, rows: [{ transactions: textWith(marked), version: 6 }], requests: [], log: '' });
      }
    } finally {
      await Promise.all([esplora, health].map((server) => new Promise((resolve) => server.close(resolve))));
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }, 90_000);
});
