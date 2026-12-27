/**
 * @test-kind e2e
 * Real:   the program recalculate-nonstandard of the backend built from this checkout, run against the slot's rbitcoin and MariaDB (SDK consumer-environment); an anchor output that is created and spent on the regtest chain
 * Faked:  the stored block: its height and hash are made up, because the rule for anchor outputs depends on mainnet heights that regtest never reaches; the transactions in it are real
 * Proves: the program reads the marked transactions from rbitcoin, takes the mark off the one that spends an anchor output, leaves an ordinary transaction and one rbitcoin does not know as they are, and names each case in its counts
 */
import { test, expect } from '@playwright/test';
import { mineBlocks, rpc, rpcRawTransaction, waitForEsploraSync } from 'ordpool-sdk/e2e';
import { MARK, runOverBlock, summaryOf, V2 } from './stored-marks';

const WALLET = '-rpcwallet=ordpool-e2e';
const HEIGHT = 981_800;
const HASH = HEIGHT.toString(16).padStart(64, '0');

test('the mark goes from a real anchor spend and from nothing else', async () => {
  const anchorAddress: string = JSON.parse(rpc('decodescript', '51024e73')).address;
  const funding = rpc(WALLET, 'sendtoaddress', anchorAddress, '0.00002');
  const anchor = rpcRawTransaction(funding).vout.find((o) => o.scriptPubKey.hex === '51024e73');
  if (!anchor) { throw new Error(`${funding} has no anchor output`); }
  const spend = rpc('sendrawtransaction', rpc('createrawtransaction', JSON.stringify([{ txid: funding, vout: anchor.n }]), JSON.stringify([{ [rpc(WALLET, 'getnewaddress', '', 'bech32')]: '0.00001' }])));
  await waitForEsploraSync(mineBlocks(1));

  const unknown = 'ab'.repeat(32);
  const textWith = (flagsOfSpend: number): string => summaryOf([[spend, flagsOfSpend], [funding, V2 | MARK], [unknown, V2 | MARK]]);
  const { status, stdout, stderr, stored } = runOverBlock('recalculate-nonstandard', { height: HEIGHT, hash: HASH, summary: textWith(V2 | MARK) }, { TEMPLATES: 'no' });
  expect(stdout, stderr).toContain(`block ${HEIGHT} ${HASH}: 3 of 3 marked, 1 cleared, 0 non-standard, 1 standard for another reason, 1 unknown to the node`);
  expect(status).toBe(0);
  expect(stored).toEqual([[textWith(V2), '6']]);
});
