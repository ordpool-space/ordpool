import { TxnOutput } from 'ordpool-sdk';

import { CoinRow, coinCardOf, fiatOf, moneyOf } from './calm-form';

/**
 * The coin card's fee line carries the fee in the page's chosen fiat currency,
 * formatted by the SDK the same way as the cost line (`fiatOf`), and in sats
 * alone without a live rate.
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
    expect(coinCardOf(row, snap, fee, () => null, { currency: 'USD', rate: 100_000 })?.feeLine).toBe('Fee\u00a0954\u00a0sats\u00a0($0.95)');
  });

  it('adds the euro value, as the cost line writes it, when the chosen currency is EUR', () => {
    const eur = { currency: 'EUR', rate: 90_000 };
    expect(coinCardOf(row, snap, fee, () => null, eur)?.feeLine).toBe(`Fee\u00a0954\u00a0sats\u00a0(${fiatOf(eur, 954)})`);
    expect(fiatOf(eur, 954)).toContain('€');
  });

  it('adds the value of the coin itself', () => {
    expect(coinCardOf(row, snap, fee, () => null, { currency: 'USD', rate: 100_000 }).amountLabel).toBe('50\u00a0000\u00a0sats\u00a0($50.00)');
    expect(coinCardOf(row, snap, fee, () => null, null).amountLabel).toBe('50\u00a0000\u00a0sats');
  });

  it('stays in sats without a rate', () => {
    expect(coinCardOf(row, snap, fee, () => null, null)?.feeLine).toBe('Fee\u00a0954\u00a0sats');
  });
});

describe('an amount inside a sentence', () => {
  it('carries the fiat half in parentheses with a rate, and stays in sats without one', () => {
    expect(moneyOf({ currency: 'USD', rate: 50_000 }, 21_000)).toBe('21\u00a0000\u00a0sats ($10.50)');
    expect(moneyOf({ currency: 'EUR', rate: 50_000 }, 21_000)).toBe('21\u00a0000\u00a0sats (€10.50)');
    expect(moneyOf(null, 21_000)).toBe('21\u00a0000\u00a0sats');
  });
});
