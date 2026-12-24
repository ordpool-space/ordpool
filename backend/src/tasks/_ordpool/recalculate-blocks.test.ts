import { readOptions } from './recalculate-blocks';
import { isPaused } from './recalculation';

jest.mock('../../database');

const FIRST_HEIGHT = 767_430;
const SETTINGS = { MODE: 'dry-run', KIND: 'statistics', START: '856500', END: '856502', PAUSE_MS: '250', PAUSE_FROM: '12:00', PAUSE_TO: '12:30', MIN_FREE_GB: '300', DISK_PATH: '/data' };
const read = (changes: Record<string, string | undefined>, list = ''): ReturnType<typeof readOptions> => readOptions({ ...SETTINGS, ...changes }, () => list, FIRST_HEIGHT);

describe('the settings of a recalculation', () => {
  test('range and list become one ascending list in which each height stands once', () => {
    expect(read({ HEIGHTS_FILE: 'x' }, '900000\n856501\n\n800000\n')).toEqual({
      kind: 'statistics', write: false, heights: [800000, 856500, 856501, 856502, 900000], listed: new Set([900000, 856501, 800000]),
      pauseMs: 250, dailyPause: { from: '12:00', to: '12:30' }, minFreeBytes: 300e9, diskPath: '/data',
    });
  });

  test('the list alone is enough', () => {
    expect(read({ START: undefined, END: undefined, HEIGHTS_FILE: 'x' }, '900000').heights).toEqual([900000]);
  });

  test('only MODE=write writes', () => {
    expect(read({ MODE: 'write' }).write).toBe(true);
  });

  test.each([
    ['MODE', undefined], ['MODE', '1'], ['KIND', undefined], ['KIND', 'both'], ['START', undefined], ['END', undefined], ['END', '856499'], ['START', '1e6'],
    ['START', '767429'], ['PAUSE_MS', undefined], ['PAUSE_MS', '-1'], ['PAUSE_FROM', undefined], ['PAUSE_TO', undefined], ['PAUSE_FROM', '24:00'], ['PAUSE_TO', '9:30'], ['PAUSE_TO', '12:00'], ['MIN_FREE_GB', undefined], ['MIN_FREE_GB', ''], ['DISK_PATH', undefined],
  ])('%s=%s is refused', (name, value) => {
    expect(() => read({ [name]: value })).toThrow();
  });

  test('neither range nor list is refused, as is a list with anything but heights', () => {
    expect(() => read({ START: undefined, END: undefined })).toThrow('Neither a range nor a list');
    expect(() => read({ HEIGHTS_FILE: 'x' }, '900000\n856501,')).toThrow('HEIGHTS_FILE');
  });
});

describe('the daily pause', () => {
  const noon = { from: '12:00', to: '12:30' };
  const midnight = { from: '23:30', to: '00:15' };
  test.each([
    [noon, '2026-12-25T10:59:59Z', false], [noon, '2026-12-25T11:00:00Z', true], [noon, '2026-12-25T11:29:59Z', true], [noon, '2026-12-25T11:30:00Z', false],
    // In summer the same local time is an hour earlier in UTC.
    [noon, '2026-07-01T09:59:59Z', false], [noon, '2026-07-01T10:00:00Z', true], [noon, '2026-07-01T10:30:00Z', false],
    [midnight, '2026-12-25T22:29:59Z', false], [midnight, '2026-12-25T22:30:00Z', true], [midnight, '2026-12-25T23:00:00Z', true], [midnight, '2026-12-25T23:14:59Z', true],
    [midnight, '2026-12-25T23:15:00Z', false], [midnight, '2026-12-25T11:00:00Z', false],
  ])('%j at %s: %s', (pause, now, paused) => {
    expect(isPaused(pause, new Date(now))).toBe(paused);
  });
});
