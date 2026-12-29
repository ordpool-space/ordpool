/**
 * @test-kind e2e
 * Real:   ordpool-missing-stats.ts and node-sources.ts of the backend built from this checkout, run against the slot's bitcoind, rbitcoin and MariaDB (SDK consumer-environment); a block bitcoind mines with an inscription that is also a cat, a rune mint and a rune etching with its commitment, and a block with an output of every type
 * Faked:  the height the block is stored at, because the backend looks for missing stats from the first mainnet inscription on
 * Proves: a block without stats gets them from rbitcoin; with no esplora server the first attempt fails, the log names the change to Bitcoin Core and the next attempt reads from there; both sources give the same rows in every stats table, and the same transactions with the same type name for every script
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA, pubSchnorr } from '@scure/btc-signer/utils';
import { rpc, waitForEsploraSync } from 'ordpool-sdk/e2e';
import { mineEveryScript } from './every-script-block';
import { sql } from './stored-marks';

const WALLET = '-rpcwallet=ordpool-e2e';
const BACKEND = path.join(__dirname, '../../../backend');
const DATABASE = 'missing_stats_e2e';
const HEIGHT = 981_900;
const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const KEY = new Uint8Array(32).fill(7);

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const concat = (...parts: (Uint8Array | number[])[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => [...part]));
const push = (data: Uint8Array): Uint8Array => concat([data.length], data);
/** LEB128, the numbers of a runestone. */
function varint(n: bigint): number[] {
  return n < 128n ? [Number(n)] : [Number(n & 127n) | 128, ...varint(n >> 7n)];
}
/** OP_RETURN OP_13 and one push of the runestone's numbers. */
const runestone = (...numbers: bigint[]): Uint8Array => concat([0x6a, 0x5d], push(Uint8Array.from(numbers.flatMap(varint))));

const [OP_0, OP_IF, OP_ENDIF, OP_1, OP_DROP] = [0x00, 0x63, 0x68, 0x51, 0x75];
const ENVELOPE = concat([OP_0, OP_IF], push(utf8('ord')), [0x01, 0x01], push(utf8('text/plain')), [OP_0], push(utf8('both sources')), [OP_ENDIF, OP_1]);
/** The number of a rune name, and its commitment: the little-endian bytes an etching has to reveal. */
const RUNE = [...'BOTHSOURCESGIVEIT'].reduce((n, letter, i) => (i ? (n + 1n) * 26n : 0n) + BigInt(letter.charCodeAt(0) - 65), 0n);
const COMMITMENT = Uint8Array.from((RUNE.toString(16).length % 2 ? '0' : '').concat(RUNE.toString(16)).match(/../g) ?? [], (byte) => parseInt(byte, 16)).reverse();

/** Taproot outputs anyone can spend over their one script path. */
const LEAVES = { inscription: ENVELOPE, etching: concat(push(COMMITMENT), [OP_DROP, OP_1]), mint: Uint8Array.of(OP_1) };
type Artifact = keyof typeof LEAVES;
/** What the spend of each creates next to its first output. */
const EXTRA: Record<Artifact, Uint8Array[]> = {
  inscription: [],
  etching: [runestone(2n, 1n, 4n, RUNE, 6n, 21_000n)], // flags: etching; rune; premine
  mint: [runestone(20n, 1n, 20n, 0n)], // mint of rune 1:0
};

/** Mines the commitments, buries them under six blocks and mines one block that reveals them all. */
function mineArtifacts(): { hash: string; txids: Record<Artifact, string> } {
  const miner = rpc(WALLET, 'getnewaddress', '', 'bech32');
  const kinds = Object.keys(LEAVES) as Artifact[];
  const commits = kinds.map((kind) => {
    const pay = btc.p2tr(pubSchnorr(KEY), { script: LEAVES[kind] }, REGTEST, true);
    return { kind, pay, txid: rpc(WALLET, 'sendtoaddress', pay.address ?? '', '0.0002') };
  });
  rpc(WALLET, 'generatetoaddress', '6', miner);
  const raws = commits.map(({ kind, pay, txid }) => {
    const { vout } = JSON.parse(rpc('getrawtransaction', txid, 'true')) as { vout: { scriptPubKey: { hex: string } }[] };
    const [[controlBlock, leaf]] = pay.tapLeafScript ?? [];
    return hex.encode(btc.RawTx.encode({
      version: 2, segwitFlag: true, lockTime: kind === 'inscription' ? 21 : 0,
      witnesses: [[leaf.subarray(0, -1), btc.TaprootControlBlock.encode(controlBlock)]],
      inputs: [{ txid: hex.decode(txid), index: vout.findIndex((o) => o.scriptPubKey.hex === hex.encode(pay.script)), finalScriptSig: new Uint8Array(), sequence: 0xfffffffd }],
      outputs: [{ amount: 10_000n, script: btc.p2wpkh(pubECDSA(KEY), REGTEST).script }, ...EXTRA[kind].map((script) => ({ amount: 0n, script }))],
    }));
  });
  const { hash } = JSON.parse(rpc('generateblock', miner, JSON.stringify(raws))) as { hash: string };
  const [, ...txids] = (JSON.parse(rpc('getblock', hash)) as { tx: string[] }).tx;
  return { hash, txids: Object.fromEntries(kinds.map((kind, i) => [kind, txids[i]])) as Record<Artifact, string> };
}

/** Runs a few lines with the modules of the built backend, whose config `change` may change, and gives what they print. Warnings go to stderr. */
function inBackend(program: string, change: (config: { DATABASE: Record<string, unknown>; ESPLORA: Record<string, unknown> }) => void = () => undefined): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'both-sources-'));
  try {
    const config = JSON.parse(fs.readFileSync(path.join(BACKEND, 'broadcast-log-e2e.config.json'), 'utf8'));
    change(config);
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    const { status, stdout, stderr } = spawnSync(process.execPath, ['-e', program], {
      cwd: path.join(BACKEND, 'dist'), encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, MEMPOOL_CONFIG_FILE: path.join(folder, 'config.json') },
    });
    expect(status, stderr).toBe(0);
    return stdout + stderr;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

type Rows = Record<string, string[][]>;

/**
 * Has the backend catch up on the stats of one block, in a database of its own,
 * and trying again after a failure as its indexer does. Every row of every
 * stats table comes back.
 */
function catchUp(hash: string, esplora?: string): { log: string; rows: Rows } {
  const { nTx } = JSON.parse(rpc('getblockheader', hash)) as { nTx: number };
  const tables = sql(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'mempool' AND table_name LIKE 'ordpool\\_stats%' ORDER BY table_name`).map(([name]) => name);
  sql(`CREATE OR REPLACE DATABASE ${DATABASE}; GRANT ALL ON ${DATABASE}.* TO 'mempool'@'%';
    ${['blocks', ...tables].map((name) => `CREATE TABLE ${DATABASE}.${name} LIKE mempool.${name};`).join('\n')}
    SET SESSION sql_mode = '';
    INSERT INTO ${DATABASE}.blocks (height, hash, fee_span, stale, tx_count, blockTimestamp) VALUES (${HEIGHT}, '${hash}', '[]', 0, ${nTx}, NOW())`);
  try {
    const log = inBackend(`
      const missingStats = require('./api/ordpool-missing-stats').default;
      const attempt = () => missingStats.processMissingStats(1).catch((e) => { console.log(e.message); });
      attempt().then((done) => done || attempt()).then(() => process.exit(0));`, (config) => {
      config.DATABASE.DATABASE = DATABASE;
      if (esplora) { config.ESPLORA.REST_API_URL = esplora; }
    });
    return { log, rows: Object.fromEntries(tables.map((name) => [name, sql(`SELECT * FROM ${DATABASE}.${name}`)])) };
  } finally {
    sql(`DROP DATABASE ${DATABASE}`);
  }
}

/** The stats from rbitcoin, after checking that Bitcoin Core gives the same when there is no esplora server. */
function sameFromBoth(hash: string): Rows {
  const { nTx } = JSON.parse(rpc('getblockheader', hash)) as { nTx: number };
  const read = `Block #${HEIGHT} | ${nTx} txs |`;
  const change = 'reading blocks from Bitcoin Core instead of the esplora server';

  const rbitcoin = catchUp(hash);
  expect(rbitcoin.log).toContain(`${read} esplora: `);
  expect(rbitcoin.log).not.toContain(change);
  expect(rbitcoin.rows.ordpool_stats).toHaveLength(1);

  const core = catchUp(hash, 'http://127.0.0.1:1');
  expect(core.log).toContain(`block #${HEIGHT} failed (attempt 1/3): `);
  expect(core.log).toContain(change);
  expect(core.log).toContain(`${read} Bitcoin Core: `);
  expect(core.rows).toEqual(rbitcoin.rows);
  return rbitcoin.rows;
}

test('rbitcoin and Bitcoin Core give the same stats for an inscription, a cat and runes', async () => {
  const { hash, txids } = mineArtifacts();
  await waitForEsploraSync((JSON.parse(rpc('getblockheader', hash)) as { height: number }).height);
  const rows = sameFromBoth(hash);
  const naming = (txid: string): string[] => Object.keys(rows).filter((table) => rows[table].some((row) => row.includes(txid)));
  expect({ inscription: naming(txids.inscription), etching: naming(txids.etching), mint: rows.ordpool_stats_rune_mint.map((row) => row.includes('1:0')) })
    .toEqual({ inscription: expect.arrayContaining(['ordpool_stats_cat21_mint']), etching: expect.arrayContaining(['ordpool_stats_rune_etch']), mint: [true] });
});

test('rbitcoin and Bitcoin Core give the same stats for outputs of every type', async () => {
  const { hash } = mineEveryScript({ rpc, wallet: WALLET });
  await waitForEsploraSync((JSON.parse(rpc('getblockheader', hash)) as { height: number }).height);
  sameFromBoth(hash);
});

interface Output { scriptpubkey: string; scriptpubkey_type: string }
interface Read { txid: string; fee: number; size: number; weight: number; version: number; locktime: number; status: object; vin: { prevout: Output | null }[]; vout: Output[] }

/** The transactions of a block as the backend holds them, read from one of its two sources. */
function readFrom(source: 'esplora' | 'bitcoind', hash: string): Read[] {
  const printed = inBackend(`
    require('./tasks/_ordpool/node-sources').nodeSources('${source}').readBlockTransactions('${hash}')
      .then((txs) => { process.stdout.write('\\nTXS ' + JSON.stringify(txs) + '\\n', () => process.exit(0)); });`);
  const [line] = printed.split('\n').filter((l) => l.startsWith('TXS '));
  return JSON.parse(line.slice(4));
}

test('rbitcoin and Bitcoin Core give the same transactions, with the same type name for every script', async () => {
  const { hash } = mineEveryScript({ rpc, wallet: WALLET });
  await waitForEsploraSync((JSON.parse(rpc('getblockheader', hash)) as { height: number }).height);
  const [rbitcoin, core] = [readFrom('esplora', hash), readFrom('bitcoind', hash)];

  // The names on their own first: a wrong one that changes no flag would show nowhere else.
  const names = (txs: Read[]): string[][] => txs.flatMap((tx) => [...tx.vin.map((vin) => vin.prevout), ...tx.vout].flatMap((out) => out ? [[tx.txid, out.scriptpubkey, out.scriptpubkey_type]] : []));
  expect(names(core)).toEqual(names(rbitcoin));
  expect([...new Set(names(rbitcoin).map(([, , type]) => type))].sort())
    .toEqual(['anchor', 'empty', 'multisig', 'op_return', 'p2pk', 'p2sh', 'unknown', 'v0_p2wpkh', 'v0_p2wsh', 'v1_p2tr']);

  const fields = (txs: Read[]): object[] => txs.map(({ txid, fee, size, weight, version, locktime, status, vin, vout }) => ({ txid, fee, size, weight, version, locktime, status, vin, vout }));
  expect(fields(core)).toEqual(fields(rbitcoin));
});
