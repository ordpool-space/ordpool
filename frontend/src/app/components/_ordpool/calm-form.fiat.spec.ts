import { TxnOutput } from 'ordpool-sdk';

import { CoinRow, coinCardOf } from './calm-form';

/**
 * The coin card's fee line carries the fee's fiat value from the SDK, which
 * formats in dollars only: with the US dollar chosen the line adds it, with
 * another currency the card stays in sats rather than showing dollars beside a
 * cost line in that other currency.
 */
const TXID = 'ab'.repeat(32);
const row: CoinRow = {
  paymentOutput: { txid: TXID, vout: 0, value: 50_000, status: { confirmed: true } } as TxnOutput,
  scan: { kind: 'scanned-clean' } as CoinRow['scan'],
  bucket: 'clean',
  available: true,
};
const snap = { feeRate: 2, fundingRecommendation: { status: 'auto', recommended: null }, resolvedFundingUtxo: null } as Parameters<typeof coinCardOf>[1];
const fee = { txid: TXID, vout: 0, finalFeeSats: 954, vsize: 300, absorbedSubDustSats: 0, unavailableReason: null } as Parameters<typeof coinCardOf>[2];

describe('coin card fee line and the chosen fiat currency', () => {
  it('adds the dollar value when the chosen currency is USD', () => {
    expect(coinCardOf(row, snap, fee, () => null, { currency: 'USD', rate: 100_000 })?.feeLine).toBe('Fee\u00a0954\u00a0sat\u00a0($0.95)');
  });

  it('stays in sats with another currency or without a rate', () => {
    expect(coinCardOf(row, snap, fee, () => null, { currency: 'EUR', rate: 90_000 })?.feeLine).toBe('Fee 954 sat');
    expect(coinCardOf(row, snap, fee, () => null, null)?.feeLine).toBe('Fee 954 sat');
  });
});
