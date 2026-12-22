import { logTxSize } from 'ordpool-parser';
import { blockSubsidy, COINBASE_PLACEHOLDER_TXID, coinbasePlaceholder, isCoinbasePlaceholder, withCoinbasePlaceholder } from './coinbase-placeholder';
import { layOutBlock, vbytesPerUnit } from './block-layout';
import { TransactionStripped } from '@interfaces/node-api.interface';

const tx = (txid: string, fee: number, vsize: number): TransactionStripped => ({ txid, fee, vsize, value: 0 });

describe('blockSubsidy', () => {
  it('follows Bitcoin Core\'s GetBlockSubsidy', () => {
    expect(blockSubsidy(0)).toBe(5_000_000_000);
    expect(blockSubsidy(209_999)).toBe(5_000_000_000);
    expect(blockSubsidy(210_000)).toBe(2_500_000_000);
    expect(blockSubsidy(840_000)).toBe(312_500_000);
    expect(blockSubsidy(1_050_000)).toBe(156_250_000);
    // 50 BTC >> 33 rounds down to 0 sats long before the 64th halving
    expect(blockSubsidy(210_000 * 33)).toBe(0);
    expect(blockSubsidy(210_000 * 64)).toBe(0);
  });
});

describe('coinbasePlaceholder', () => {
  it('has no fee, the given size and subsidy plus fees as value', () => {
    const ph = coinbasePlaceholder(312, 980_400, 1_234_567);
    expect(ph).toEqual({ txid: COINBASE_PLACEHOLDER_TXID, fee: 0, vsize: 312, value: 312_500_000 + 1_234_567, rate: 0 });
    expect(isCoinbasePlaceholder(ph.txid)).toBe(true);
    expect(isCoinbasePlaceholder('ab'.repeat(32))).toBe(false);
  });

  it('goes in front once, replacing an older one', () => {
    const old = coinbasePlaceholder(200, 1, 0);
    const next = coinbasePlaceholder(300, 1, 0);
    expect(withCoinbasePlaceholder([old, tx('a', 1, 1)], next)).toEqual([next, tx('a', 1, 1)]);
    expect(withCoinbasePlaceholder([old, tx('a', 1, 1)], null)).toEqual([tx('a', 1, 1)]);
  });

  it('stands top left in every layout', () => {
    const opts = { unitVbytes: vbytesPerUnit(1_000_000, 86), gridWidth: 86 };
    const txs = withCoinbasePlaceholder([tx('a', 900, 300), tx('b', 100, 300)], coinbasePlaceholder(300, 980_400, 10_000));
    for (const kind of ['block', 'fee', 'bitmap'] as const) {
      const slot = layOutBlock(txs, kind, opts).slots.get(COINBASE_PLACEHOLDER_TXID);
      expect(slot && [slot.x, slot.y]).toEqual([0, 0]);
    }
    // in the Bitmap layout its square follows the value: 3.125 BTC plus fees
    const bitmap = layOutBlock(txs, 'bitmap', opts).slots.get(COINBASE_PLACEHOLDER_TXID);
    expect(bitmap?.size).toBe(logTxSize(312_510_000));
  });
});
