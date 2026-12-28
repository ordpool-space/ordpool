/**
 * @test-kind e2e
 * Real:   the program recalculate-static-flags of the backend built from this checkout, run against the slot's rbitcoin and MariaDB (SDK consumer-environment); a whole regtest block in which an anchor output is spent; the flags the running backend computes for that block
 * Faked:  the height the block is stored at, because the rule for anchor outputs depends on mainnet heights that regtest never reaches; one flag no transaction of the block has
 * Real:   for the comparison of both sources, a block with an output of every type, created and spent, that bitcoind mines and rbitcoin reads
 * Proves: the program reads every transaction of a block with the outputs it spends from rbitcoin, agrees with the running backend about every flag but the mark that is wrong at the stored height, takes that mark off and leaves the block alone when a deviation has no reason; with SOURCE=bitcoind it gives every flag and every reason it gives with rbitcoin
 */
import { test, expect } from '@playwright/test';
import { mineBlocks, regtestServiceUrls, rpc, rpcRawTransaction, waitForEsploraSync } from 'ordpool-sdk/e2e';
import { mineEveryScript } from './every-script-block';
import { MARK, runOverBlock } from './stored-marks';

const WALLET = '-rpcwallet=ordpool-e2e';
const HEIGHT = 981_800;
/** The flag "annex", which no transaction of this block has. */
const ANNEX = 1n << 28n;

type Stored = { txid: string; flags: string }[];

test('compares and corrects a real block with an anchor spend', async () => {
  const anchorAddress: string = JSON.parse(rpc('decodescript', '51024e73')).address;
  const funding = rpc(WALLET, 'sendtoaddress', anchorAddress, '0.00002');
  const anchor = rpcRawTransaction(funding).vout.find((o) => o.scriptPubKey.hex === '51024e73');
  if (!anchor) { throw new Error(`${funding} has no anchor output`); }
  await waitForEsploraSync(mineBlocks(1));
  const spend = rpc('sendrawtransaction', rpc('createrawtransaction', JSON.stringify([{ txid: funding, vout: anchor.n }]), JSON.stringify([{ [rpc(WALLET, 'getnewaddress', '', 'bech32')]: '0.00001' }])));
  await waitForEsploraSync(mineBlocks(1));
  const hash = rpc('getbestblockhash');

  const answer = await fetch(`${regtestServiceUrls().ordpoolBackend}/api/v1/block/${hash}/summary`);
  expect(answer.status).toBe(200);
  const computed: Stored = (await answer.json()).map((tx: Stored[number]) => ({ ...tx, flags: `${tx.flags}` }));
  expect(computed.map((tx) => tx.txid)).toEqual([expect.any(String), spend]);
  // At its regtest height an anchor spend is non-standard; at the height it is stored at it is not.
  expect(computed.map((tx) => BigInt(tx.flags) & BigInt(MARK))).toEqual([0n, BigInt(MARK)]);
  const without = (flag: bigint): string => JSON.stringify(computed.map((tx) => tx.txid === spend ? { ...tx, flags: `${BigInt(tx.flags) & ~flag}` } : tx));
  const [marked, right] = [without(0n), without(BigInt(MARK))];
  const run = (summary: string, settings: Record<string, string | undefined>): ReturnType<typeof runOverBlock> =>
    runOverBlock('recalculate-static-flags', { height: HEIGHT, hash, summary }, settings);
  const COMPARE = { MODE: 'compare', SAMPLE: 'all', FLAG_LOG: undefined };
  const COUNTED = '"withoutRow":0,"leftToBackend":0,"unreadable":0,"otherMultisig":0,"unexplained":0,"deviations"';

  const compared = run(marked, COMPARE);
  expect(compared.stdout, compared.stderr).toContain(`"transactions":2,"changedRows":1,"unchangedRows":0,${COUNTED}:{"nonstandard set: anchor called unknown":{"count":1,"lowest":${HEIGHT},"highest":${HEIGHT}}}`);
  expect(compared.status).toBe(0);
  expect(compared.stored).toEqual([[marked, '6']]);

  const written = run(marked, { BITS: 'nonstandard' });
  expect(written.stdout, written.stderr).toContain('static flags: complete, 1 of 1 blocks');
  expect(written.status).toBe(0);
  expect(written.stored).toEqual([[right, '6']]);

  const again = run(right, COMPARE);
  expect(again.stdout, again.stderr).toContain(`"transactions":2,"changedRows":0,"unchangedRows":1,${COUNTED}:{}`);
  expect(again.status).toBe(0);

  const strange = JSON.stringify(computed.map((tx) => tx.txid === spend ? { ...tx, flags: `${BigInt(tx.flags) | ANNEX}` } : tx));
  const refused = run(strange, { BITS: 'nonstandard,annex' });
  expect(refused.stdout, refused.stderr).toContain(`block ${HEIGHT} ${hash}: UNEXPLAINED ${spend} annex set`);
  expect(refused.status).toBe(1);
  expect(refused.stored).toEqual([[strange, '6']]);
});

test('bitcoind and rbitcoin give the same flags and reasons for outputs of every type', async () => {
  const { hash, created, spends } = mineEveryScript({ rpc, wallet: WALLET });
  const { height } = JSON.parse(rpc('getblockheader', hash)) as { height: number };
  await waitForEsploraSync(height);
  const answer = await fetch(`${regtestServiceUrls().ordpoolBackend}/api/v1/block/${hash}/summary`);
  expect(answer.status).toBe(200);
  const computed: Stored = (await answer.json()).map((tx: Stored[number]) => ({ ...tx, flags: `${tx.flags}` }));
  expect(computed.map((tx) => tx.txid)).toEqual([expect.any(String), created, ...Object.values(spends)]);
  const withFlag = (flag: bigint): string[] => computed.filter((tx) => BigInt(tx.flags) & flag).map((tx) => tx.txid);
  expect(withFlag(ANNEX)).toEqual([spends['taproot with an annex']]);
  // Every bit below the flags of ordpool-parser is wrong, so each compared flag deviates and is given a reason or none.
  const wrong = computed.map((tx) => ({ ...tx, flags: `${BigInt(tx.flags) ^ ((1n << 48n) - 1n)}` }));

  const found = ['esplora', 'bitcoind'].map((SOURCE) => {
    const run = (stored: Stored): ReturnType<typeof runOverBlock> =>
      runOverBlock('recalculate-static-flags', { height, hash, summary: JSON.stringify(stored) }, { MODE: 'compare', SAMPLE: 'all', FLAG_LOG: undefined, SOURCE });
    const right = run(computed);
    expect(right.stdout, right.stderr).toContain(`transactions from ${SOURCE}`);
    expect(right.stdout, right.stderr).toContain(`"transactions":${computed.length},"changedRows":0,"unchangedRows":1,`);
    expect(right.status).toBe(0);
    const { status, stdout, stderr } = run(wrong);
    expect(status).toBe(1);
    // Without the times, which are never the same twice.
    return `${stdout}${stderr}`.match(new RegExp(`block ${height} ${hash}: .*|\\{"transactions".*?(?=, database)`, 'g'));
  });
  expect(found[0]?.length).toBeGreaterThan(computed.length);
  expect(found[1]).toEqual(found[0]);
});
