import { OrdpoolCountPipe, OrdpoolFeeRatePipe, OrdpoolShortIdPipe } from './formats.pipe';

const NBSP = '\u00a0';

describe('the format pipes', () => {
  it.each<[unknown, string]>([
    [63786, `63${NBSP}786`], [0, '0'], [999, '999'], [123456789012345678901n, `123${NBSP}456${NBSP}789${NBSP}012${NBSP}345${NBSP}678${NBSP}901`],
    [1234.256, `1${NBSP}234.26`], [153.25, '153.25'], [1999.999, `2${NBSP}000`], [NaN, 'NaN'], [null, ''], [undefined, ''],
  ])('ordpoolCount shows %p as %p', (value, shown) => {
    expect(new OrdpoolCountPipe().transform(value as number)).toBe(shown);
  });

  it.each<[unknown, string]>([[2.793, `2.79${NBSP}sat/vB`], [3, `3${NBSP}sat/vB`], [0.1, `0.1${NBSP}sat/vB`], ['1.0050', `1.01${NBSP}sat/vB`], ['', ''], [null, ''], [undefined, '']])('ordpoolFeeRate shows %p as %p', (value, shown) => {
    expect(new OrdpoolFeeRatePipe().transform(value as number)).toBe(shown);
  });

  it.each<[unknown, string]>([['6fb976ab' + '0'.repeat(50) + '442799i0', '6fb976ab…442799i0'], ['short', 'short'], [null, ''], [undefined, '']])('ordpoolShortId shows %p as %p', (value, shown) => {
    expect(new OrdpoolShortIdPipe().transform(value as string)).toBe(shown);
  });
});
