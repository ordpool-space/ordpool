/**
 * @test-kind e2e
 * Real:   the ordpool backend built from this checkout, the slot's rbitcoin and electrs (SDK consumer-environment, profile electrs) on the same regtest chain, an address with 5002 transactions: four payments and 4998 block rewards
 * Faked:  rbitcoin's refusal of a very large history (503, its own words), which its limits on regtest do not produce for this address. A server on the socket gives that one answer and passes everything else on to rbitcoin
 * Proves: the balance history the address page asks for (`/txs/summary?limit=5000`) comes from electrs when rbitcoin refuses it. Its first page is 5000 rows long although electrs never sees the `limit`, the cursor (`after_txid`) gets the rest, and both pages together are the history bitcoind has, no row twice and none missing, also where the page ends in the middle of a block. A smaller `limit` and a cursor that is no txid keep rbitcoin's refusal
 */
import { test, expect } from '@playwright/test';
import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { schnorr } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';
import { Network, toScureNetwork } from 'ordpool-sdk';
import { mineBlocks, rpc, rpcJson, stackPort, waitForEsploraBlock, waitForEsploraSync } from 'ordpool-sdk/e2e';

const WALLET = '-rpcwallet=ordpool-e2e';
const BACKEND = path.join(__dirname, '../../../backend');
const RBITCOIN_PORT = stackPort('rbitcoin');
const RBITCOIN = `http://127.0.0.1:${RBITCOIN_PORT}`;
const ELECTRS = `http://127.0.0.1:${stackPort('electrs')}`;
/** rbitcoin `crates/rbitcoin-store/src/error.rs`: `SH_SPEND_REFUSAL_PREFIX` with the cause of `ShSpendRefusal::PageBudget`. */
const REFUSAL = 'scripthash spend index: page read budget exceeded';

/** The rows both servers give at most, `limit=5000` or not. */
const PAGE = 5000;
/** Together with two of the three payments of one block they fill a page: the page ends inside that block. */
const REWARDS = PAGE - 2;

interface Row { txid: string; value: number; height: number; time: number }
interface Block { height: number; time: number; tx: { txid: string; vout: { value: number; scriptPubKey: { address?: string } }[] }[] }

async function rows(url: string): Promise<Row[]> {
  const res = await fetch(url);
  const body = await res.text();
  expect(res.status, `${url}: ${body.slice(0, 200)}`).toBe(200);
  return (JSON.parse(body) as Row[]).map(({ txid, value, height, time }) => ({ txid, value, height, time }));
}

/** Where two histories part, null when they are the same: a diff of thousands of rows says nothing. */
function difference(got: Row[], want: Row[]): unknown {
  const at = Array.from({ length: Math.max(got.length, want.length) }).findIndex((_, i) => JSON.stringify(got[i]) !== JSON.stringify(want[i]));
  return at === -1 ? null : { at, got: got[at], want: want[at], lengths: [got.length, want.length] };
}

/** What `address` received in these blocks, as bitcoind has it, newest first. Nothing is ever spent from it. */
async function historyFromBitcoind(address: string, hashes: string[]): Promise<Row[]> {
  const found: Row[] = [];
  for (let i = 0; i < hashes.length; i += 500) {
    const res = await fetch(`http://127.0.0.1:${stackPort('bitcoindRpc')}/`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from('ordpool:ordpool').toString('base64')}` },
      body: JSON.stringify(hashes.slice(i, i + 500).map((hash, id) => ({ id, method: 'getblock', params: [hash, 2] }))),
    });
    const answers = (await res.json() as { id: number; result: Block }[]).sort((a, b) => a.id - b.id);
    for (const { result: { height, time, tx } } of answers) {
      for (const { txid, vout } of tx) {
        const paid = vout.filter((o) => o.scriptPubKey.address === address);
        if (paid.length) { found.push({ txid, value: paid.reduce((sum, o) => sum + Math.round(o.value * 1e8), 0), height, time }); }
      }
    }
  }
  return found.reverse();
}

/** Both servers have indexed the chain up to its tip. */
async function bothSynced(): Promise<void> {
  const height = Number(rpc('getblockcount'));
  await waitForEsploraSync(height);
  await waitForEsploraBlock({ esploraUrl: ELECTRS, height, blockHash: rpc('getblockhash', String(height)), timeoutMs: 30_000 });
}

/** rbitcoin as the backend sees it, with `/txs/summary` refused. `refused` holds the queries it refused. */
function refusingRbitcoin(): { server: http.Server; refused: string[] } {
  const refused: string[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (/^\/address\/[^/]+\/txs\/summary/.test(url)) {
      refused.push(url);
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end(REFUSAL);
      return;
    }
    const upstream = http.request({ host: '127.0.0.1', port: RBITCOIN_PORT, path: url, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', (e) => res.destroy(e));
    req.pipe(upstream);
  });
  return { server, refused };
}

/** A TCP port nobody listens on. */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise((r) => probe.close(r));
  return port;
}

test('a balance history rbitcoin refuses comes from electrs, page by page', async () => {
  const address = btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, toScureNetwork(Network.Regtest), true).address;
  if (!address) { throw new Error('no address for the key'); }
  const hashes: string[] = [];
  for (const amounts of [['0.1'], ['0.2', '0.3', '0.4']]) {
    for (const amount of amounts) { rpc(WALLET, 'sendtoaddress', address, amount); }
    hashes.push(rpc('getblockhash', String(mineBlocks(1))));
  }
  for (let left = REWARDS; left > 0; left -= 1000) {
    hashes.push(...rpcJson<string[]>('generatetoaddress', String(Math.min(left, 1000)), address));
    await bothSynced();
  }
  const history = await historyFromBitcoind(address, hashes);
  expect(history.length).toBe(REWARDS + 4);
  const [first, second] = [history.slice(0, PAGE), history.slice(PAGE)];
  // The first page ends between two payments of the same block.
  expect(first[PAGE - 1].height).toBe(second[0].height);
  const cursor = `after_txid=${first[PAGE - 1].txid}`;
  await expect.poll(async () => difference(await rows(`${ELECTRS}/address/${address}/txs/summary`), first)).toBeNull();
  // electrs reads the cursor from the path only: asked by query it answers the first page again, with 200.
  expect(difference(await rows(`${ELECTRS}/address/${address}/txs/summary?${cursor}`), first)).toBeNull();

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-'));
  const { server, refused } = refusingRbitcoin();
  let backend: ChildProcess | null = null;
  try {
    const socketPath = path.join(folder, 'esplora.sock');
    await new Promise<void>((r) => server.listen(socketPath, r));
    const config = JSON.parse(fs.readFileSync(path.join(BACKEND, 'broadcast-log-e2e.config.json'), 'utf8'));
    const port = await freePort();
    config.MEMPOOL.HTTP_PORT = port;
    config.DATABASE = { ENABLED: false };
    config.ESPLORA = {
      REST_API_URL: ELECTRS,
      UNIX_SOCKET_PATH: socketPath,
      READYZ_URL: `http://127.0.0.1:${stackPort('rbitcoinHealth')}/readyz`,
      SH_CREATES_FALLBACK_URL: ELECTRS,
    };
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    let log = '';
    const child = spawn(process.execPath, ['dist/index.js'], {
      cwd: BACKEND, env: { PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json') },
    });
    backend = child;
    child.stdout.on('data', (c) => { log += c; });
    child.stderr.on('data', (c) => { log += c; });

    const api = `http://127.0.0.1:${port}/api`;
    // Up, with its gate to rbitcoin open: an address answer comes from rbitcoin.
    await expect.poll(async () => {
      if (child.exitCode !== null) { throw new Error(`the backend exited with ${child.exitCode}:\n${log.slice(-4000)}`); }
      const res = await fetch(`${api}/address/${address}`).catch((e: Error) => e);
      return res instanceof Error ? res.message : res.status;
    }).toBe(200);

    const summary = `/address/${address}/txs/summary`;
    // rbitcoin itself, not refusing, pages the same way: a reader may get one page from each.
    for (const server of [api, RBITCOIN]) {
      expect(difference(await rows(`${server}${summary}?limit=${PAGE}`), first), server).toBeNull();
      expect(difference(await rows(`${server}${summary}?limit=${PAGE}&${cursor}`), second), server).toBeNull();
    }
    // The chart draws back from this balance, so it ends on the right value whatever the first page leaves out.
    const { chain_stats: stats } = await (await fetch(`${api}/address/${address}`)).json();
    expect(stats.funded_txo_sum - stats.spent_txo_sum).toBe(history.reduce((sum, row) => sum + row.value, 0));

    const kept = ['limit=2', `limit=${PAGE}&after_txid=`, `limit=${PAGE}&after_txid=..%2Futxo`];
    for (const query of kept) {
      const res = await fetch(`${api}${summary}?${query}`);
      expect([query, res.status, await res.text()]).toEqual([query, 503, REFUSAL]);
    }
    expect(refused).toEqual([`limit=${PAGE}`, `limit=${PAGE}&${cursor}`, ...kept].map((query) => `${summary}?${query}`));
  } finally {
    if (backend && backend.exitCode === null) {
      const gone = new Promise((r) => backend?.once('exit', r));
      backend.kill('SIGKILL');
      await gone;
    }
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
