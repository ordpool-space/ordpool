import { TxnOutput } from 'ordpool-sdk';

import { amountPieces, CoinRow, coinCardOf, fiatOf, moneyOf } from './calm-form';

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

describe('where an amount changes from sats to bitcoin', () => {
  const usd = { currency: 'USD', rate: 100_000 };

  it.each([
    [999_999, '999\u00a0999\u00a0sats', '($1,000.00)'],
    [1_000_000, '0.01000000\u00a0BTC', '($1,000.00)'],
  ])('%s sats read the same in a sentence and on a coin card', (sats, amount, value) => {
    const coin = { ...row, paymentOutput: { ...row.paymentOutput, value: sats } };
    expect([moneyOf(usd, sats), coinCardOf(coin, snap, fee, () => null, usd).amountLabel]).toEqual([`${amount} ${value}`, `${amount}\u00a0${value}`]);
    expect([moneyOf(null, sats), coinCardOf(coin, snap, fee, () => null, null).amountLabel]).toEqual([amount, amount]);
  });
});

describe('the reason a coin cannot be picked', () => {
  const refused = { ...row, available: false };
  const refusal = { ...fee, finalFeeSats: null, vsize: null, unavailableReason: 'It holds 700\u00a0sats, too few.', unavailableReasonParts: ['It holds ', { sats: 700 }, ', too few.'] } as Parameters<typeof coinCardOf>[2];

  it('gives an amount in it its value with a rate, and stays in sats without one', () => {
    expect(coinCardOf(refused, snap, refusal, () => null, { currency: 'USD', rate: 100_000 }).disabledReason).toContain('It holds 700\u00a0sats\u00a0($0.70), too few.');
    expect(coinCardOf(refused, snap, refusal, () => null, null).disabledReason).toContain('It holds 700\u00a0sats, too few.');
  });

  it('is a sentence for the person when nobody worded the error, never the error itself', () => {
    const thrown = { ...fee, finalFeeSats: null, vsize: null, unavailableReason: 'Funding insufficient: input=700, needed=954' } as Parameters<typeof coinCardOf>[2];
    const card = coinCardOf(refused, snap, thrown, () => null, { currency: 'USD', rate: 100_000 });
    expect(card.disabledReason).toBe('Can\u2019t be picked: the transaction cannot be built with this coin.');
    expect(JSON.stringify(card)).not.toContain('input=');
  });
});

describe('where an amount line may break', () => {
  it('is before the value and nowhere else, and the text stays the same', () => {
    expect(amountPieces('50\u00a0000\u00a0sats\u00a0($50.00)')).toEqual(['50\u00a0000\u00a0sats\u00a0', '($50.00)']);
    expect(amountPieces('50\u00a0000\u00a0sats')).toEqual(['50\u00a0000\u00a0sats', '']);
  });
});

describe('an amount inside a sentence', () => {
  it('carries the fiat half in parentheses with a rate, and stays in sats without one', () => {
    expect(moneyOf({ currency: 'USD', rate: 50_000 }, 21_000)).toBe('21\u00a0000\u00a0sats ($10.50)');
    expect(moneyOf({ currency: 'EUR', rate: 50_000 }, 21_000)).toBe('21\u00a0000\u00a0sats (€10.50)');
    expect(moneyOf(null, 21_000)).toBe('21\u00a0000\u00a0sats');
  });
});
