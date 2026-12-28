/**
 * @test-kind e2e
 * Real:   the program recalculate-fee-rates of the backend built from this checkout, run against the slot's bitcoind and MariaDB (SDK consumer-environment); a regtest block with one paying transaction beside its coinbase; the average the running backend gives that block
 * Faked:  the averages stored before a run: one over the weight of the whole block, one the node cannot confirm
 * Proves: getblockstats answers what the program asks for by name, the backend and the program compute the same average from it, its whole part is Bitcoin Core's avgfeerate, and the program names, corrects and then accepts an average that counted the coinbase
 */
import { test, expect } from '@playwright/test';
import { mineBlocks, regtestServiceUrls, rpc, waitForEsploraSync } from 'ordpool-sdk/e2e';
import { runOverBlock } from './stored-marks';

const WALLET = '-rpcwallet=ordpool-e2e';

test('compares and corrects the average fee rate of a real block', async () => {
  rpc(WALLET, '-named', 'sendtoaddress', `address=${rpc(WALLET, 'getnewaddress')}`, 'amount=0.01', 'fee_rate=20.5');
  await waitForEsploraSync(mineBlocks(1));
  const hash = rpc('getbestblockhash');
  const [stats, { weight }] = [JSON.parse(rpc('getblockstats', JSON.stringify(hash))), JSON.parse(rpc('getblock', hash))];
  expect(stats.txs).toBeGreaterThan(1);
  const [exact, overWholeBlock] = [stats.total_weight, weight].map((w) => stats.totalfee / (w / 4));
  expect(Math.floor(exact)).toBe(stats.avgfeerate);
  expect(Math.floor(overWholeBlock)).toBeLessThan(stats.avgfeerate);

  const answer = await fetch(`${regtestServiceUrls().ordpoolBackend}/api/v1/block/${hash}`);
  expect(answer.status).toBe(200);
  expect((await answer.json()).extras).toMatchObject({ avgFeeRate: exact, totalFees: stats.totalfee, avgFee: stats.avgfee });

  const run = (average: number, settings: Record<string, string>): ReturnType<typeof runOverBlock> => runOverBlock('recalculate-fee-rates', {
    height: stats.height, hash, summary: '[]', columns: { fees: stats.totalfee, weight, tx_count: stats.txs, median_fee: 3, avg_fee_rate: average },
  }, settings, 'SELECT median_fee, avg_fee_rate FROM blocks');

  const compared = run(overWholeBlock, { MODE: 'compare' });
  expect(compared.stdout, compared.stderr).toContain(`block ${stats.height} ${hash}: average ${overWholeBlock} is out of range, avgfeerate ${stats.avgfeerate}, computed ${exact}`);
  expect(compared.stdout).toContain('{"exact":0,"inRange":0,"outOfRange":1,"feesDiffer":0,"changedMeanwhile":0}');
  expect(compared.status).toBe(0);
  expect(compared.stored.map((row) => row.map(Number))).toEqual([[3, overWholeBlock]]);

  const written = run(overWholeBlock, { MODE: 'write', RATES: 'average' });
  expect(written.stdout, written.stderr).toContain(`block ${stats.height} ${hash}: average ${overWholeBlock} -> ${exact}`);
  expect(written.status).toBe(0);
  expect(written.stored.map((row) => row.map(Number))).toEqual([[3, exact]]);

  const again = run(exact, { MODE: 'compare' });
  expect(again.stdout, again.stderr).toContain('{"exact":1,"inRange":0,"outOfRange":0,"feesDiffer":0,"changedMeanwhile":0}');
  expect(again.status).toBe(0);
});
