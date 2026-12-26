/**
 * @test-kind e2e
 * Real:   the ordpool backend built from this checkout and run against the slot's bitcoind + rbitcoin + MariaDB (SDK consumer-environment); commit and reveal of a real inscription built by ordpool-sdk and signed by the regtest wallet
 * Faked:  nothing
 * Proves: every transaction rbitcoin accepts through the backend's POST /api/tx and POST /api/txs/package is stored once in ordpool_broadcast_txs, with its endpoint, the request's Origin and the parser's traits; the dry run and refused transactions are not stored; a body that is not hex is answered 400 by the backend itself and the same transaction in hex is accepted afterwards; the backend's own mempool has what was sent; a database fault never fails the broadcast
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { createInscribeTransactions, Network, toScureNetwork } from 'ordpool-sdk';
import { mineBlocks, regtestServiceUrls, rpc, waitForEsploraSync, waitForUtxoAt } from 'ordpool-sdk/e2e';
import { OrdpoolTransactionFlags } from 'ordpool-parser';

/**
 * The broadcast log of the ordpool backend, against real nodes.
 *
 * The backend runs from source (the workflow builds it and points it at the
 * slot's rbitcoin, bitcoind and MariaDB). Each case sends through the
 * backend's /api routes exactly as a browser on one of our sites does, then
 * reads the table straight from MariaDB.
 *
 * The CI workflow is e2e-regtest-broadcast-log.yml.
 */

const BACKEND = regtestServiceUrls().ordpoolBackend;
const WALLET = '-rpcwallet=ordpool-e2e';
const scureRegtest = toScureNetwork(Network.Regtest);

function mariadbContainer(): string {
  const prefix = process.env.E2E_PREFIX;
  if (!prefix) { throw new Error('E2E_PREFIX is not set: run inside a stack slot (ordpool-sdk scripts/e2e-slots.mjs)'); }
  return `${prefix}-consumer-mariadb`;
}

/** Run SQL in the slot's MariaDB as root; tab-separated rows. */
function sql(statement: string): string[][] {
  const out = execFileSync('docker', ['exec', mariadbContainer(), 'mariadb', '-uroot', '-pordpool', 'mempool', '-N', '-B', '-e', statement], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
}

interface LogRow { txid: string; firstAcceptedAt: string; endpoint: string; origin: string | null; inscriptionCount: number | null; flags: bigint | null }

function logRows(txids: string[]): LogRow[] {
  const list = txids.map((t) => `'${t}'`).join(',');
  return sql(`SELECT txid, first_accepted_at, endpoint, IFNULL(origin, 'NULL'), IFNULL(inscription_count, 'NULL'), IFNULL(CAST(ordpool_flags AS CHAR), 'NULL') FROM ordpool_broadcast_txs WHERE txid IN (${list}) ORDER BY txid`)
    .map(([txid, firstAcceptedAt, endpoint, origin, count, flags]) => ({
      txid, firstAcceptedAt, endpoint,
      origin: origin === 'NULL' ? null : origin,
      inscriptionCount: count === 'NULL' ? null : Number(count),
      flags: flags === 'NULL' ? null : BigInt(flags),
    }));
}

async function post(path: string, body: string, contentType: string, origin?: string): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = { 'content-type': contentType };
  if (origin) { headers.origin = origin; }
  const res = await fetch(`${BACKEND}${path}`, { method: 'POST', headers, body });
  return { status: res.status, body: await res.text() };
}

/** A fresh 1 BTC coin of the regtest wallet, confirmed and visible in rbitcoin. */
async function fundedCoin(): Promise<{ addr: string; pubkey: Uint8Array; utxo: { txid: string; vout: number; value: number } }> {
  const addr = rpc(WALLET, 'getnewaddress', '', 'bech32');
  const pubkey = new Uint8Array(Buffer.from(JSON.parse(rpc(WALLET, 'getaddressinfo', addr)).pubkey, 'hex'));
  rpc(WALLET, 'sendtoaddress', addr, '1.0');
  await waitForEsploraSync(mineBlocks(1));
  const utxo = await waitForUtxoAt(addr, 100_000_000);
  return { addr, pubkey, utxo: { txid: utxo.txid, vout: utxo.vout, value: utxo.value } };
}

/** Commit (signed by the regtest wallet) and reveal of a text inscription, nothing sent. */
async function signedInscribe(label: string): Promise<{ commitHex: string; revealHex: string; commitTxid: string; revealTxid: string }> {
  const f = await fundedCoin();
  const built = createInscribeTransactions({
    paymentOutput: { ...f.utxo, status: { confirmed: true } },
    paymentPublicKey: f.pubkey,
    paymentAddress: f.addr,
    recipientAddress: btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scureRegtest, true).address!, // why: p2tr of a valid x-only key always has an address
    body: new TextEncoder().encode(`broadcast log: ${label}`),
    contentType: 'text/plain;charset=utf-8',
    feeRatePerVbyte: 2,
    network: Network.Regtest,
  });
  const processed = JSON.parse(rpc(WALLET, '-named', 'walletprocesspsbt', `psbt=${base64.encode(built.commitPsbt)}`, 'sign=true', 'finalize=true')) as { complete: boolean; hex: string };
  expect(processed.complete).toBe(true);
  return { commitHex: processed.hex, revealHex: built.revealHex, commitTxid: built.commitTxid, revealTxid: built.revealTxid };
}

/** The reveal with one signature byte flipped: same txid, refused by the node. */
function withBrokenSignature(revealHex: string): string {
  const tx = btc.Transaction.fromRaw(hex.decode(revealHex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
  const sig = hex.encode(tx.getInput(0).finalScriptWitness![0]); // why: a finalized reveal always carries its script-path witness
  expect(revealHex.split(sig).length).toBe(2);
  return revealHex.replace(sig, sig.slice(0, 2) === '00' ? `01${sig.slice(2)}` : `00${sig.slice(2)}`);
}

/** A signed wallet payment, not sent. */
function signedPayment(): { hex: string; txid: string } {
  const to = rpc(WALLET, 'getnewaddress', '', 'bech32');
  const sent = JSON.parse(rpc(WALLET, '-named', 'send', `outputs={"${to}":0.001}`, 'fee_rate=2', 'options={"add_to_wallet":false}')) as { hex: string; complete: boolean };
  expect(sent.complete).toBe(true);
  return { hex: sent.hex, txid: JSON.parse(rpc('decoderawtransaction', sent.hex)).txid };
}

function locktimeOf(txHex: string): number {
  return JSON.parse(rpc('decoderawtransaction', txHex)).locktime;
}

/** bitcoind's mempool. The backend sends to rbitcoin, which passes it on a moment later: poll for what was sent. */
function inMempool(txid: string): boolean {
  return (JSON.parse(rpc('getrawmempool')) as string[]).includes(txid);
}

/** The recording runs after the answer; wait for the rows to appear. */
async function waitForRows(txids: string[], n: number): Promise<LogRow[]> {
  await expect.poll(() => logRows(txids).length, { timeout: 10_000 }).toBe(n);
  return logRows(txids);
}

/** The backend has a transaction in its own mempool once it answers when it first saw it; 0 means it does not. */
async function waitUntilInBackendMempool(txids: string[]): Promise<void> {
  const query = txids.map((t) => `txId[]=${t}`).join('&');
  await expect.poll(async () => {
    const res = await fetch(`${BACKEND}/api/v1/transaction-times?${query}`);
    return res.ok ? ((await res.json()) as number[]).map((seconds) => seconds > 0) : res.status;
  }, { timeout: 30_000 }).toEqual(txids.map(() => true));
}

/** Wait long enough that a recording which should not happen would have happened. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 2_000));
}

const hasFlag = (flags: bigint | null, flag: bigint) => flags !== null && (flags & flag) === flag;

test.describe.configure({ mode: 'serial' });

test.describe('broadcast log (ordpool backend against regtest rbitcoin + MariaDB)', () => {
  test.beforeAll(async () => {
    await expect.poll(async () => (await fetch(`${BACKEND}/api/v1/backend-info`)).status, { timeout: 30_000 }).toBe(200);
    // The migration ran: the table is there and empty.
    expect(sql(`SELECT COUNT(*) FROM ordpool_broadcast_txs`)).toEqual([['0']]);
  });

  let first: { commitHex: string; revealHex: string; commitTxid: string; revealTxid: string };

  test('the dry run stores nothing; the package stores commit and reveal with origin and parser traits', async () => {
    first = await signedInscribe('first');
    const pkg = JSON.stringify([first.commitHex, first.revealHex]);

    const dry = await post('/api/txs/test', pkg, 'application/json', 'https://ordpool.space');
    expect(dry.status).toBe(200);
    await settle();
    expect(logRows([first.commitTxid, first.revealTxid])).toEqual([]);

    const sent = await post('/api/txs/package', pkg, 'application/json', 'https://ordpool.space');
    expect(sent.status).toBe(200);
    expect(JSON.parse(sent.body).package_msg).toBe('success');
    await expect.poll(() => [inMempool(first.commitTxid), inMempool(first.revealTxid)]).toEqual([true, true]);

    const rows = await waitForRows([first.commitTxid, first.revealTxid], 2);
    const commit = rows.find((r) => r.txid === first.commitTxid)!; // why: waitForRows returned both rows
    const reveal = rows.find((r) => r.txid === first.revealTxid)!; // why: waitForRows returned both rows
    expect([commit.endpoint, commit.origin, reveal.endpoint, reveal.origin]).toEqual(['package', 'https://ordpool.space', 'package', 'https://ordpool.space']);
    expect([commit.inscriptionCount, reveal.inscriptionCount]).toEqual([0, 1]);
    // The backend's own mempool has both: it reads them from rbitcoin's /internal routes.
    await waitUntilInBackendMempool([first.commitTxid, first.revealTxid]);
    expect(hasFlag(reveal.flags, OrdpoolTransactionFlags.ordpool_inscription_mint)).toBe(true);
    expect(hasFlag(commit.flags, OrdpoolTransactionFlags.ordpool_inscription_mint)).toBe(false);
    // The CAT-21 mint bit follows the transaction's own locktime, read from the bytes.
    expect(hasFlag(commit.flags, OrdpoolTransactionFlags.ordpool_cat21_mint)).toBe(locktimeOf(first.commitHex) === 21);
    expect(hasFlag(reveal.flags, OrdpoolTransactionFlags.ordpool_cat21_mint)).toBe(locktimeOf(first.revealHex) === 21);
  });

  test('sending the same package again keeps one row per transaction, as first stored', async () => {
    const before = logRows([first.commitTxid, first.revealTxid]);
    await new Promise((r) => setTimeout(r, 1_100)); // first_accepted_at has second resolution
    const again = await post('/api/txs/package', JSON.stringify([first.commitHex, first.revealHex]), 'application/json', 'https://cat21.space');
    expect(again.status).toBe(200);
    await settle();
    expect(logRows([first.commitTxid, first.revealTxid])).toEqual(before);
  });

  test('a package whose reveal the node refuses stores the commit it accepted, not the reveal', async () => {
    const pair = await signedInscribe('refused reveal');
    const sent = await post('/api/txs/package', JSON.stringify([pair.commitHex, withBrokenSignature(pair.revealHex)]), 'application/json', 'https://cubes.haushoppe.art');
    expect(sent.status).toBe(200);
    expect(JSON.parse(sent.body).package_msg).toBe('transaction failed');
    await expect.poll(() => [inMempool(pair.commitTxid), inMempool(pair.revealTxid)]).toEqual([true, false]);

    const rows = await waitForRows([pair.commitTxid], 1);
    expect(rows[0]).toEqual(expect.objectContaining({ endpoint: 'package', origin: 'https://cubes.haushoppe.art', inscriptionCount: 0 }));
    await settle();
    expect(logRows([pair.revealTxid])).toEqual([]);

    // The same refused reveal on its own through POST /api/tx stores nothing either.
    const alone = await post('/api/tx', withBrokenSignature(pair.revealHex), 'text/plain');
    expect(alone.status).toBe(400);
    await settle();
    expect(logRows([pair.revealTxid])).toEqual([]);
  });

  test('POST /api/tx without an Origin stores the transaction with origin NULL', async () => {
    const payment = signedPayment();
    const sent = await post('/api/tx', payment.hex, 'text/plain');
    expect(sent).toEqual({ status: 200, body: payment.txid });
    const [row] = await waitForRows([payment.txid], 1);
    expect(row).toEqual(expect.objectContaining({ endpoint: 'tx', origin: null, inscriptionCount: 0 }));
  });

  test('a body that is not hex is refused by the backend; the same transactions in hex are accepted', async () => {
    const payment = signedPayment();
    const badTx = { status: 400, body: 'expected a transaction in hex' };
    for (const body of ['', payment.hex.slice(1), `${payment.hex.slice(0, 20)}\u0000${payment.hex.slice(20)}`, `0x${payment.hex}`]) {
      expect(await post('/api/tx', body, 'text/plain')).toEqual(badTx);
    }
    expect(inMempool(payment.txid)).toBe(false);
    // With a line break at the end, as a file sent with curl has it.
    expect(await post('/api/tx', `${payment.hex}\n`, 'text/plain')).toEqual({ status: 200, body: payment.txid });
    await expect.poll(() => inMempool(payment.txid)).toBe(true);

    const pair = await signedInscribe('input check');
    const badList = { status: 400, body: 'expected a JSON array of transactions in hex' };
    for (const route of ['/api/txs/test', '/api/txs/package']) {
      for (const list of [[pair.commitHex, 1], [pair.commitHex, `${pair.revealHex}\n`], [pair.commitHex, pair.revealHex.slice(1)]]) {
        expect(await post(route, JSON.stringify(list), 'application/json')).toEqual(badList);
      }
    }
    expect([inMempool(pair.commitTxid), inMempool(pair.revealTxid)]).toEqual([false, false]);
    await settle();
    expect(logRows([pair.commitTxid, pair.revealTxid])).toEqual([]);

    const sent = await post('/api/txs/package', JSON.stringify([pair.commitHex, pair.revealHex]), 'application/json');
    expect([sent.status, JSON.parse(sent.body).package_msg]).toEqual([200, 'success']);
    await waitForRows([payment.txid, pair.commitTxid, pair.revealTxid], 3);
  });

  test('with the table gone the broadcast still succeeds, and the backend keeps serving', async () => {
    const payment = signedPayment();
    sql('RENAME TABLE ordpool_broadcast_txs TO ordpool_broadcast_txs_away');
    try {
      const sent = await post('/api/tx', payment.hex, 'text/plain', 'https://ordpool.space');
      expect(sent).toEqual({ status: 200, body: payment.txid });
      await expect.poll(() => inMempool(payment.txid)).toBe(true);
      await settle();
    } finally {
      sql('RENAME TABLE ordpool_broadcast_txs_away TO ordpool_broadcast_txs');
    }
    expect(logRows([payment.txid])).toEqual([]);
    expect((await fetch(`${BACKEND}/api/v1/backend-info`)).status).toBe(200);
    await waitForEsploraSync(mineBlocks(1));
  });
});
