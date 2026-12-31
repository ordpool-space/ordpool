/**
 * @test-kind e2e
 * Real:   the built frontend, the ordpool backend built from this checkout and reading rbitcoin over a Unix socket, the slot's rbitcoin and bitcoind (SDK consumer-environment), an address with 64 confirmed and 3 unconfirmed transactions
 * Faked:  nothing. The socket the backend opens is handed on to the port under which the container publishes rbitcoin's own socket; a small server puts the built files and the backend on one origin, as production does
 * Proves: every page of an address and of its scripthash, in both orders, by offset and by cursor, is the history bitcoind has, transaction for transaction, also where a page ends inside a block; the unspent coins and the balance are bitcoind's; the address page shows exactly these rows on every page it links to; after a chain switch the open address page and the open scripthash page show balance and rows as the new chain has them, without a reload
 */
import { test, expect, Page } from '@playwright/test';
import { ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { mineBlocks, rpc, rpcJson, stackPort, waitForEsploraSync } from 'ordpool-sdk/e2e';
import { shownTxids } from '../paging/paging-harness';

const WALLET = '-rpcwallet=ordpool-e2e';
/** Holds the address alone, so no payment to it is ever funded with its own coins. */
const OWNER_NAME = `address-paging-${Date.now()}`;
const OWNER = `-rpcwallet=${OWNER_NAME}`;
const BACKEND = path.join(__dirname, '../../../backend');
/** ITEMS_PER_PAGE as production sets it (config:defaults:ordpool). */
const PAGE_SIZE = 25;
/** Seven payments in each of nine blocks: 25 rows end inside a block, in both orders. */
const BLOCKS = 9;
const PER_BLOCK = 7;
const CONFIRMED = BLOCKS * PER_BLOCK + 1;

// Only the site, no wallet extension.
test.use({ headless: true });

interface Vout { value: number; n: number; scriptPubKey: { address?: string } }
interface CoreTx { txid: string; vin: { txid?: string; vout?: number }[]; vout: Vout[] }
interface Coin { txid: string; vout: number; value: number }
interface Row { txid: string; status: { confirmed: boolean; block_height?: number } }

const sats = (btc: number) => Math.round(btc * 1e8);
const byOutpoint = (a: Coin, b: Coin) => `${a.txid}:${a.vout}`.localeCompare(`${b.txid}:${b.vout}`);

let address: string;
/** Confirmed transactions in chain order, oldest first, as bitcoind's blocks hold them. */
let oldestFirst: string[];
let unconfirmed: string[];
let folder: string;
let bridge: net.Server;
let site: http.Server;
let backend: ChildProcess;
let origin: string;
let log = '';

/** Spends these coins of the address to a foreign one; the wallet holds the key. */
function spend(coins: Coin[]): string {
  const inputs = coins.map(({ txid, vout }) => ({ txid, vout }));
  const paid = (coins.reduce((sum, c) => sum + c.value, 0) - 1_000) / 1e8;
  const raw = rpc('createrawtransaction', JSON.stringify(inputs), JSON.stringify([{ [rpc(WALLET, 'getnewaddress')]: paid.toFixed(8) }]));
  return rpc('sendrawtransaction', rpcJson<{ hex: string }>(OWNER, 'signrawtransactionwithwallet', raw).hex);
}

/** The unspent coins of the address as bitcoind's wallet has them, unconfirmed ones included. */
function coinsOfBitcoind(): Coin[] {
  return rpcJson<{ txid: string; vout: number; amount: number }[]>(OWNER, 'listunspent', '0', '9999999', JSON.stringify([address]))
    .map(({ txid, vout, amount }) => ({ txid, vout, value: sats(amount) })).sort(byOutpoint);
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((r) => probe.close(r));
  return port;
}

/** The built files, and the backend under `/api`, websocket included. */
function serve(root: string, port: number): http.Server {
  const types: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/api/')) {
      const upstream = http.request({ host: '127.0.0.1', port, path: url, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', (e) => res.destroy(e));
      req.pipe(upstream);
      return;
    }
    let file = path.join(root, path.normalize(decodeURIComponent(url.split('?')[0])));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { file = path.join(root, 'index.html'); }
    res.writeHead(200, { 'content-type': types[path.extname(file).slice(1)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(port, '127.0.0.1', () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  return server;
}

async function get<T>(route: string): Promise<T> {
  const res = await fetch(`${origin}/api${route}`);
  const body = await res.text();
  expect(res.status, `${route}: ${body.slice(0, 200)}`).toBe(200);
  return JSON.parse(body) as T;
}

test.beforeAll(async () => {
  rpc('createwallet', OWNER_NAME);
  address = rpc(OWNER, 'getnewaddress', '', 'bech32');
  const heights: number[] = [];
  for (let block = 0; block < BLOCKS; block++) {
    for (let i = 0; i < PER_BLOCK; i++) { rpc(WALLET, 'sendtoaddress', address, `0.00${block + 1}${i + 1}`); }
    heights.push(mineBlocks(1));
  }
  // A confirmed spend of two coins: one row, two coins fewer.
  spend(coinsOfBitcoind().slice(0, 2));
  heights.push(mineBlocks(1));
  await waitForEsploraSync(heights[heights.length - 1]);

  oldestFirst = [];
  const own = new Set<string>();
  for (const height of heights) {
    for (const tx of rpcJson<{ tx: CoreTx[] }>('getblock', rpc('getblockhash', String(height)), '2').tx) {
      const paid = tx.vout.filter((o) => o.scriptPubKey.address === address);
      const spends = tx.vin.some((i) => own.has(`${i.txid}:${i.vout}`));
      paid.forEach((o) => own.add(`${tx.txid}:${o.n}`));
      if (paid.length || spends) { oldestFirst.push(tx.txid); }
    }
  }
  expect(oldestFirst.length).toBe(CONFIRMED);
  // Two payments and a spend that wait for a block.
  unconfirmed = [
    rpc(WALLET, 'sendtoaddress', address, '0.031'),
    rpc(WALLET, 'sendtoaddress', address, '0.032'),
    spend([coinsOfBitcoind().filter((c) => oldestFirst.includes(c.txid))[0]]),
  ];

  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'paging-'));
  const socketPath = path.join(folder, 'esplora.sock');
  bridge = net.createServer((client) => {
    const upstream = net.connect(stackPort('rbitcoin'), '127.0.0.1');
    client.pipe(upstream).pipe(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  await new Promise<void>((r) => bridge.listen(socketPath, r));

  const config = JSON.parse(fs.readFileSync(path.join(BACKEND, 'broadcast-log-e2e.config.json'), 'utf8'));
  const port = await freePort();
  config.MEMPOOL.HTTP_PORT = port;
  config.DATABASE = { ENABLED: false };
  // No electrs beside it: every address answer below is rbitcoin's.
  config.ESPLORA = { UNIX_SOCKET_PATH: socketPath, READYZ_URL: `http://127.0.0.1:${stackPort('rbitcoinHealth')}/readyz` };
  fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
  backend = spawn(process.execPath, ['dist/index.js'], {
    cwd: BACKEND, env: { PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json') },
  });
  backend.stdout?.on('data', (c) => { log += c; });
  backend.stderr?.on('data', (c) => { log += c; });

  const root = process.env.BROWSER_DIR;
  if (!root) { throw new Error('BROWSER_DIR names the built frontend'); }
  site = serve(path.resolve(root), port);
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}`;
  // Up, and rbitcoin has taken all three waiting transactions from bitcoind.
  await expect.poll(async () => {
    if (backend.exitCode !== null) { throw new Error(`the backend exited with ${backend.exitCode}:\n${log.slice(-4000)}`); }
    const res = await fetch(`${origin}/api/address/${address}/txs/mempool`).catch((e: Error) => e);
    return res instanceof Error ? res.message : res.ok ? (await res.json() as Row[]).map((t) => t.txid).sort() : res.status;
  }).toEqual([...unconfirmed].sort());
});

test.afterAll(async () => {
  if (backend && backend.exitCode === null) {
    const gone = new Promise((r) => backend.once('exit', r));
    backend.kill('SIGKILL');
    await gone;
  }
  site?.closeAllConnections();
  site?.close();
  bridge?.close();
  if (folder) { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('every page of the history, by offset and by cursor, is the history bitcoind has', async () => {
  const script = rpcJson<{ scriptPubKey: string }>('validateaddress', address).scriptPubKey;
  const scripthash = createHash('sha256').update(Buffer.from(script, 'hex')).digest('hex');
  const history = { asc: oldestFirst, desc: [...oldestFirst].reverse() };
  for (const key of [`/address/${address}`, `/scripthash/${scripthash}`]) {
    for (const order of ['asc', 'desc'] as const) {
      for (const [limit, offset] of [[25, 0], [25, 25], [25, 50], [25, 64], [10, 3], [1, 63], [100, 0]]) {
        const route = `${key}/txs/chain?order=${order}&limit=${limit}${offset ? `&offset=${offset}` : ''}`;
        const rows = await get<Row[]>(route);
        expect(rows.map((t) => t.txid), route).toEqual(history[order].slice(offset, offset + limit));
        expect(rows.every((t) => t.status.confirmed), route).toBe(true);
      }
      const walked: string[] = [];
      for (let last = ''; ;) {
        const rows = await get<Row[]>(`${key}/txs/chain${last}?order=${order}&limit=10`);
        if (!rows.length) { break; }
        walked.push(...rows.map((t) => t.txid));
        expect(walked.length).toBeLessThanOrEqual(CONFIRMED);
        last = `/${walked[walked.length - 1]}`;
      }
      expect(walked, `${key} ${order}`).toEqual(history[order]);
    }
  }
});

test('the unspent coins, the balance and its history are what bitcoind has', async () => {
  const coins = coinsOfBitcoind();
  expect(coins.length).toBe(BLOCKS * PER_BLOCK - 2 + 2 - 1);
  const served = await get<Coin[]>(`/address/${address}/utxo`);
  expect(served.map(({ txid, vout, value }) => ({ txid, vout, value })).sort(byOutpoint)).toEqual(coins);

  const { chain_stats: chain, mempool_stats: mempool } = await get<Record<string, { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }>>(`/address/${address}`);
  expect([chain.tx_count, mempool.tx_count]).toEqual([CONFIRMED, unconfirmed.length]);
  const confirmed = chain.funded_txo_sum - chain.spent_txo_sum;
  expect(confirmed + mempool.funded_txo_sum - mempool.spent_txo_sum).toBe(coins.reduce((sum, c) => sum + c.value, 0));

  const summary = await get<{ txid: string; value: number }[]>(`/address/${address}/txs/summary?limit=5000`);
  expect(summary.map((r) => r.txid)).toEqual([...oldestFirst].reverse());
  expect(summary.reduce((sum, r) => sum + r.value, 0)).toBe(confirmed);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test.describe(`the address page at ${viewport.width} px`, () => {
    test.use({ viewport });

    test('shows the history bitcoind has on every page, in both orders', async ({ page }) => {
      const newestFirst = [...oldestFirst].reverse();
      const failed: string[] = [];
      // Nothing outside this machine is asked.
      await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
      page.on('response', (r) => { if (r.url().includes('/api/address/') && r.status() !== 200) { failed.push(`${r.status()} ${r.url()}`); } });
      const link = (name: string) => page.getByTestId('pager-pages-top').getByRole('link', { name });
      const query = () => new URL(page.url()).search;
      const rows = (p: Page) => expect.poll(() => shownTxids(p));

      await page.goto(`${origin}/address/${address}`);
      await expect(page.getByTestId('address-tx-total')).toHaveText(`${CONFIRMED + unconfirmed.length} transactions`);
      // The waiting ones stand above the first page, in the order they were seen.
      await expect.poll(async () => (await shownTxids(page)).slice(unconfirmed.length)).toEqual(newestFirst.slice(0, PAGE_SIZE));
      expect((await shownTxids(page)).slice(0, unconfirmed.length).sort()).toEqual([...unconfirmed].sort());

      await link('Next').click();
      await expect.poll(query).toBe('?page=2');
      await rows(page).toEqual(newestFirst.slice(PAGE_SIZE, 2 * PAGE_SIZE));
      await link('Last').click();
      await expect.poll(query).toBe('?page=3');
      await rows(page).toEqual(newestFirst.slice(2 * PAGE_SIZE));

      await page.getByTestId('pager-order-asc').click();
      await expect.poll(query).toBe('?order=asc');
      await rows(page).toEqual(oldestFirst.slice(0, PAGE_SIZE));
      await link('Last').click();
      await expect.poll(query).toBe('?order=asc&page=3');
      await rows(page).toEqual(oldestFirst.slice(2 * PAGE_SIZE));
      // The backend has just started and names its latest blocks to the open page; none of them counts twice.
      await expect(page.getByTestId('address-tx-total')).toHaveText(`${CONFIRMED + unconfirmed.length} transactions`);

      await expect(page.getByTestId('pager-error')).toHaveCount(0);
      expect(failed).toEqual([]);
    });
  });
}

// Last: it mines the waiting transactions, so the history above is no longer the address's.
test('a chain switch: the open pages follow balance and rows without a reload', async ({ page, context }) => {
  const script = rpcJson<{ scriptPubKey: string }>('validateaddress', address).scriptPubKey;
  const scripthash = createHash('sha256').update(Buffer.from(script, 'hex')).digest('hex');
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  const confirmedBalance = async () => {
    const { chain_stats: s } = await get<Record<string, { funded_txo_sum: number; spent_txo_sum: number }>>(`/address/${address}`);
    return s.funded_txo_sum - s.spent_txo_sum;
  };
  const byScript = await context.newPage();
  await page.goto(`${origin}/address/${address}`);
  await byScript.goto(`${origin}/scripthash/${scripthash}`);
  /** Both pages: the confirmed balance, how many rows carry the badge of a waiting transaction, and that none of the three is there twice or missing. */
  const show = async (sum: number, waiting: number) => {
    for (const [name, p] of [['address', page], ['scripthash', byScript]] as const) {
      await expect(p.locator('tr', { hasText: 'Confirmed balance' }), name).toContainText((sum / 1e8).toFixed(8));
      await expect.poll(async () => (await shownTxids(p)).filter((t) => unconfirmed.includes(t)).sort(), name).toEqual([...unconfirmed].sort());
      await expect(p.locator('app-transactions-list app-confirmations').getByText('Unconfirmed', { exact: true }), name).toHaveCount(waiting);
    }
  };
  const before = await confirmedBalance();
  await show(before, unconfirmed.length);

  const taken = mineBlocks(1);
  await waitForEsploraSync(taken);
  const after = coinsOfBitcoind().reduce((sum, c) => sum + c.value, 0);
  expect(after).not.toBe(before);
  await show(after, 0);

  // Two empty blocks in place of the one that took the three: they wait again.
  rpc('invalidateblock', rpc('getblockhash', String(taken)));
  const miner = rpc(WALLET, 'getnewaddress');
  for (let i = 0; i < 2; i++) { rpc('generateblock', miner, '[]'); }
  await waitForEsploraSync(taken + 1);
  expect(rpcJson<string[]>('getrawmempool').sort()).toEqual(expect.arrayContaining([...unconfirmed].sort()));
  await show(before, unconfirmed.length);
  expect(await confirmedBalance()).toBe(before);

  await waitForEsploraSync(mineBlocks(1));
  await show(after, 0);
  await byScript.close();
});
