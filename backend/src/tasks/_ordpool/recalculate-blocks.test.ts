import { readOptions } from './recalculate-blocks';
import { isPaused } from './manual-run';
import { WaitClock } from './recalculation';

jest.mock('../../database');

const FIRST_HEIGHT = 767_430;
const SETTINGS = { MODE: 'dry-run', KIND: 'statistics', START: '856500', END: '856502', PAUSE_MS: '250', PAUSE_FROM: '12:00', PAUSE_TO: '12:30', MIN_FREE_GB: '300', DISK_PATH: '/data' };
const read = (changes: Record<string, string | undefined>, list = ''): ReturnType<typeof readOptions> => readOptions({ ...SETTINGS, ...changes }, () => list, FIRST_HEIGHT);

describe('the settings of a recalculation', () => {
  test('range and list become one ascending list in which each height stands once', () => {
    expect(read({ HEIGHTS_FILE: 'x' }, '900000\n856501\n\n800000\n')).toEqual({
      kind: 'statistics', write: false, heights: [800000, 856500, 856501, 856502, 900000], listed: new Set([900000, 856501, 800000]),
      pauseMs: 250, dailyPause: { from: '12:00', to: '12:30' }, minFreeBytes: 300e9, diskPath: '/data', flagLog: null,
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

  test.each([['flags', 'write'], ['flags-undo', 'write'], ['flags-undo', 'dry-run']])('KIND=%s MODE=%s needs FLAG_LOG', (KIND, MODE) => {
    expect(read({ KIND, MODE, FLAG_LOG: '/logs/x' })).toMatchObject({ kind: KIND, write: MODE === 'write', flagLog: '/logs/x' });
    expect(() => read({ KIND, MODE })).toThrow('FLAG_LOG is missing');
    expect(() => read({ KIND, MODE, FLAG_LOG: '' })).toThrow('FLAG_LOG is missing');
  });

  test.each([['flags', 'dry-run'], ['statistics', 'write'], ['statistics', 'dry-run']])('KIND=%s MODE=%s refuses FLAG_LOG, it would log nothing', (KIND, MODE) => {
    expect(read({ KIND, MODE }).flagLog).toBeNull();
    expect(() => read({ KIND, MODE, FLAG_LOG: '/logs/x' })).toThrow('keeps no log');
  });

  test('the way back takes heights below the first inscription, the other kinds do not', () => {
    const early = { START: '0', END: '2', FLAG_LOG: '/logs/x' };
    expect(read({ ...early, KIND: 'flags-undo' }).heights).toEqual([0, 1, 2]);
    expect(() => read({ ...early, KIND: 'flags', MODE: 'write' })).toThrow('Height 0 is below the first height');
    expect(() => read({ ...early, FLAG_LOG: undefined })).toThrow('Height 0 is below the first height');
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

describe('the wait for one thing', () => {
  const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 24, 12, minutes));
  const started = (): { clock: WaitClock; lines: string[]; waiting: (minutes: number) => void } => {
    const lines: string[] = [];
    const clock = new WaitClock((line) => lines.push(line));
    return { clock, lines, waiting: (minutes) => clock.waiting('block 7 in ordpool_stats', '3 of 9 blocks done', at(minutes)) };
  };

  test('a line every five minutes, the end after thirty', () => {
    const { lines, waiting } = started();
    for (let minute = 0; minute < 30; minute++) { waiting(minute); }
    expect(lines).toEqual([5, 10, 15, 20, 25].map((m) => `waiting for ${m} minutes for block 7 in ordpool_stats. 3 of 9 blocks done`));
    expect(() => waiting(30)).toThrow('waited 30 minutes for block 7 in ordpool_stats. 3 of 9 blocks done. The same command goes on from here');
  });

  test('an interruption does not count, the time before and after it does', () => {
    const { clock, lines, waiting } = started();
    waiting(0);
    waiting(20);
    clock.interrupt();
    waiting(200);
    waiting(209);
    expect(lines).toHaveLength(2);
    expect(() => waiting(210)).toThrow('waited 30 minutes');
  });

  test('waiting for something else starts anew', () => {
    const { clock, lines, waiting } = started();
    waiting(0);
    waiting(29);
    clock.restart();
    waiting(30);
    waiting(59);
    expect(lines).toHaveLength(2);
    expect(() => waiting(60)).toThrow('waited 30 minutes');
  });
});
