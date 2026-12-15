import { convertVerboseBlockToSimplePlus, DigitalArtifactAnalyserService, OrdpoolTransactionFlags } from 'ordpool-parser';

/**
 * SEAM TEST, load-bearing: do not delete as redundant with the parser's own
 * suite. ordpool-parser starts some protocols at their reference indexer's
 * activation height (BRC-20 at 779832, OPI config.rs:18-26) and reads the
 * height from `tx.status.block_height`. A consumer path that hands over
 * transactions WITHOUT `status` makes every tx look unconfirmed, which the
 * parser treats as above every activation height: old blocks would be
 * counted by today's rules. The parser's suite cannot see that; only the
 * consumer's own path can.
 *
 * Path under test: ordpool-missing-stats.ts reads a block over Bitcoin RPC at
 * verbosity 2, converts it with convertVerboseBlockToSimplePlus, and passes the
 * result to analyseTransactions (blocks.ts does the same with esplora txs,
 * which carry `status` natively; common.ts per tx).
 */
const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');
const push = (h: string): string => (h.length / 2).toString(16).padStart(2, '0') + h;

// A real ord envelope with a BRC-20 deploy, content type text/plain;charset=utf-8.
const BODY = hex('{"p":"brc-20","op":"deploy","tick":"ordi","max":"21000000","lim":"1000"}');
const ENVELOPE = '0063' + push(hex('ord')) + '0101' + push(hex('text/plain;charset=utf-8')) + '00' + push(BODY) + '68';

/** bitcoind getblock verbosity 2, the fields the converter reads. */
function verboseBlock(height: number): any {
  const tx = {
    txid: 'ab'.repeat(32), hash: 'ab'.repeat(32), version: 2, locktime: 0, size: 300, vsize: 150, weight: 600, fee: 0.00001,
    vin: [{ txid: '00'.repeat(32), vout: 0, txinwitness: [ENVELOPE, 'c0' + '11'.repeat(32)], sequence: 4294967293, prevout: { value: 0.0001, scriptPubKey: { hex: '5120' + '22'.repeat(32), type: 'witness_v1_taproot' } } }],
    vout: [{ value: 0.00000546, n: 0, scriptPubKey: { hex: '5120' + '33'.repeat(32), type: 'witness_v1_taproot' } }],
  };
  const coinbase = { ...tx, txid: 'cb'.repeat(32), hash: 'cb'.repeat(32), vin: [{ coinbase: '03', sequence: 4294967295 }] };
  return { hash: 'ee'.repeat(32), height, time: 1678000000, tx: [coinbase, tx] };
}

/** The block statistics' BRC-20 count and the tx's flag, as the backend computes both. */
async function brc20(height: number): Promise<{ count: number; flagged: boolean }> {
  const transactions = convertVerboseBlockToSimplePlus(verboseBlock(height));
  expect(transactions[1].status?.block_height).toBe(height);
  const stats = await DigitalArtifactAnalyserService.analyseTransactions(transactions);
  const flags = await DigitalArtifactAnalyserService.analyseTransaction(transactions[1] as any, 0n);
  return { count: stats.amounts.brc20, flagged: (flags & OrdpoolTransactionFlags.ordpool_brc20) !== 0n };
}

describe('SEAM: activation heights reach the parser through the RPC block path', () => {
  it('a BRC-20 deploy one block below 779832 is not BRC-20', async () => {
    await expect(brc20(779831)).resolves.toEqual({ count: 0, flagged: false });
  });

  it('the same deploy at 779832 is BRC-20', async () => {
    await expect(brc20(779832)).resolves.toEqual({ count: 1, flagged: true });
  });
});
