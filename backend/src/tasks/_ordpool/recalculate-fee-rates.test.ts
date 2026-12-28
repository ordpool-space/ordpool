import { isRounded, readFeeRateOptions } from './recalculate-fee-rates';

const ENV = { MODE: 'dry-run', RATES: 'average', START: '970000', END: '981000', PAUSE_MS: '50', PAUSE_FROM: '03:20', PAUSE_TO: '04:30' };

describe('the settings of a fee rate run', () => {
  it('reads them all', () => {
    expect(readFeeRateOptions(ENV)).toEqual({ mode: 'dry-run', rates: 'average', start: 970000, end: 981000, pauseMs: 50, dailyPause: { from: '03:20', to: '04:30' } });
    expect(readFeeRateOptions({ ...ENV, MODE: 'write', RATES: 'median-and-average' })).toMatchObject({ mode: 'write', rates: 'median-and-average' });
    expect(readFeeRateOptions({ ...ENV, MODE: 'compare', RATES: undefined })).toMatchObject({ mode: 'compare', rates: null });
  });
  it.each(Object.keys(ENV))('refuses to run without %s', (name) => {
    expect(() => readFeeRateOptions({ ...ENV, [name]: undefined })).toThrow(new RegExp(name));
  });
  it.each([[{ MODE: 'yes' }, /MODE/], [{ RATES: 'median' }, /RATES is neither/], [{ MODE: 'compare' }, /RATES is for dry-run and write/], [{ START: '-1' }, /START/], [{ START: '981001' }, /above END/], [{ PAUSE_TO: '24:00' }, /PAUSE_TO/], [{ PAUSE_TO: '03:20' }, /both/]])(
    'refuses %j', (wrong, message) => {
      expect(() => readFeeRateOptions({ ...ENV, ...wrong })).toThrow(message);
    });
});

describe('isRounded', () => {
  // Stored and computed medians of the blocks named here, read on 2026-12-27.
  it.each([
    ['block 981527, below 1', 0, 0.20228310502283117, true],
    ['block 900000, rounded up', 2, 1.5100014998840998, true],
    ['block 981700, a whole number itself', 1, 1, true],
    ['exactly half', 2, 2.5, true],
    ['exactly half, from below', 3, 2.5, true],
    ['just over half', 2, 2.5000001, false],
    ['just over half, from below', 3, 2.4999999, false],
    ['block 912753, another method', 3, 3.517, false],
    ['block 300000, half empty', 19, 0, false],
    ['decimals already there', 0.171, 0.2, false],
  ])('%s: %d and %d', (_case, stored, exact, expected) => {
    expect(isRounded(stored, exact)).toBe(expected);
  });
});
