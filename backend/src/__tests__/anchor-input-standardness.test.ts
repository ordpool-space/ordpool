import { Common } from '../api/common';
import { TransactionExtended, TransactionFlags } from '../mempool.interfaces';

/** Transaction 53114761…7b1b of block 981800 (read from api.ordpool.space, 2026-12-27): it spends an anchor output and pays into a new one. */
function anchorSpend(prevoutType: string, prevoutScript = '51024e73'): TransactionExtended {
  return {
    txid: '5311476134fdc4d61a2103f9da3c6d7ed100853d44bcd2dbebe6a63220e77b1b', version: 2, locktime: 0,
    vin: [{
      txid: 'bc7cdedeab7d7814ebd07b82fcdd9371a4522e07f692f52012b3171fa40315dc', vout: 0,
      prevout: { scriptpubkey: prevoutScript, scriptpubkey_asm: 'OP_PUSHNUM_1 OP_PUSHBYTES_2 ' + prevoutScript.slice(4), scriptpubkey_type: prevoutType, scriptpubkey_address: 'bc1pfeessrawgf', value: 257 },
      scriptsig: '', scriptsig_asm: '', is_coinbase: false, sequence: 4294967293,
    }],
    vout: [
      { scriptpubkey: '51024e73', scriptpubkey_asm: 'OP_PUSHNUM_1 OP_PUSHBYTES_2 4e73', scriptpubkey_type: prevoutType, scriptpubkey_address: 'bc1pfeessrawgf', value: 256 },
      { scriptpubkey: '6a5d0414011400', scriptpubkey_asm: 'OP_RETURN OP_PUSHNUM_13 OP_PUSHBYTES_4 14011400', scriptpubkey_type: 'op_return', value: 0 },
    ],
    size: 80, weight: 320, sigops: 0, fee: 1,
    status: { confirmed: true, block_height: 981800 },
  } as unknown as TransactionExtended;
}

const isMarked = async (tx: TransactionExtended, height?: number): Promise<boolean> =>
  (BigInt(await Common.getTransactionFlags(tx, height)) & TransactionFlags.nonstandard) !== 0n;

describe('the non-standard mark of a transaction that spends an anchor output', () => {
  // electrs calls the type of this script anchor, rbitcoin calls it unknown
  test.each(['anchor', 'unknown'])('follows the height rule when the server calls the type %s', async (type) => {
    expect(await isMarked(anchorSpend(type), 863_500)).toBe(true);
    expect(await isMarked(anchorSpend(type), 863_501)).toBe(false);
    expect(await isMarked(anchorSpend(type), 981_800)).toBe(false);
    expect(await isMarked(anchorSpend(type))).toBe(false);
  });

  test('goes away in the block when the mempool entry carries it', async () => {
    const tx = anchorSpend('unknown');
    tx.flags = (BigInt(await Common.getTransactionFlags(anchorSpend('unknown'))) | TransactionFlags.nonstandard).toString() as never;
    expect(await isMarked(tx, 981_800)).toBe(false);
  });

  test('stays for an input whose script nobody knows', async () => {
    expect(await isMarked(anchorSpend('unknown', '51024e74'), 981_800)).toBe(true);
    expect(await isMarked(anchorSpend('unknown', '51024e74'))).toBe(true);
  });
});
