import { fitsStoredPrices, isPriceTime } from './price-slots';

const HOUR = 3600, WEEK = 604800;
const T = 1739404800;

describe('isPriceTime', () => {
  test.each<[string, number, boolean]>([
    ['the hour that has begun', T, true],
    ['an earlier hour', T - 5 * HOUR, true],
    ['the next hour', T + HOUR, false],
    ['half past an hour', T - HOUR / 2, false],
    ['milliseconds', T * 1000, false],
    ['no number', NaN, false],
    ['a fraction', T - 0.5, false],
    ['0', 0, false],
    ['a time before 1970', -HOUR, false],
  ])('%s', (_, time, expected) => {
    expect(isPriceTime(time, T + 10)).toBe(expected);
  });
  test('compares with the clock when no time is given', () => {
    const hour = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
    expect([isPriceTime(hour), isPriceTime(hour + 2 * HOUR)]).toEqual([true, false]);
  });
});

describe('fitsStoredPrices', () => {
  const at = (offset: number, USD: number): { time: number; USD: number } => ({ time: T + offset, USD });
  test.each<[string, number, { time: number; USD: number }[], boolean]>([
    ['twice the stored price', 200, [at(-HOUR, 100)], true],
    ['more than twice', 201, [at(-HOUR, 100)], false],
    ['half the stored price', 50, [at(HOUR, 100)], true],
    ['less than half', 49, [at(HOUR, 100)], false],
    ['nothing stored', 100, [], false],
    ['a stored price a week away', 100, [at(-WEEK, 100)], true],
    ['a stored price further away than a week', 100, [at(-WEEK - HOUR, 100), at(WEEK + HOUR, 100)], false],
    ['only the nearest price before counts', 100, [at(-2 * HOUR, 100), at(-HOUR, 1000), at(-3 * HOUR, 100)], false],
    ['only the nearest price after counts', 100, [at(2 * HOUR, 100), at(HOUR, 1000), at(3 * HOUR, 100)], false],
    ['one of the two sides is enough', 100, [at(-HOUR, 7), at(HOUR, 100)], true],
    ['a row without a price does not count', 0, [at(-HOUR, 0)], false],
  ])('%s', (_, price, stored, expected) => {
    expect(fitsStoredPrices(T, price, stored)).toBe(expected);
  });
});
