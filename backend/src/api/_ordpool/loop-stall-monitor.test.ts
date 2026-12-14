jest.mock('../../logger', () => ({ __esModule: true, default: { info: jest.fn(), err: jest.fn(), warn: jest.fn(), debug: jest.fn() } }));

import { LoopStallMonitor } from './loop-stall-monitor';

// Fake time, so host load moves no measurement. A synchronous block (row
// parsing, JSON building) moves the clock while no timer can run, so the drift
// timer fires that much late, as on a blocked loop; a wait advances the timers
// on time.

/** Blocks the event loop for `ms`, as synchronous row parsing or JSON building does. */
function busy(ms: number): void {
  jest.setSystemTime(Date.now() + ms);
}

const wait = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);

describe('LoopStallMonitor', () => {
  let lines: string[];
  let monitor: LoopStallMonitor;

  beforeEach(() => {
    jest.useFakeTimers({ now: 0 });
    lines = [];
    monitor = new LoopStallMonitor({ tickMs: 20, reportMs: 50, now: () => Date.now(), log: (l) => lines.push(l) });
    monitor.start();
  });
  afterEach(() => { monitor.stop(); jest.useRealTimers(); });

  test('a span that blocks the loop synchronously is charged the block, and the stall line names it', async () => {
    await wait(30);
    const id = monitor.begin('snapshot live mints|1h|block');
    await wait(5);
    busy(150);
    await wait(5);
    const r = monitor.end(id);
    await wait(40);
    expect(r.blockedMs).toBeGreaterThanOrEqual(100);
    expect(lines.some((l) => /^ordpool loop stall \d+ms ending \S+ during: snapshot live mints\|1h\|block$/.test(l))).toBe(true);
  });

  test('a span that only waits (a slow query) is not charged', async () => {
    await wait(30);
    const id = monitor.begin('slow query');
    await wait(150);
    const r = monitor.end(id);
    expect(r.durationMs).toBeGreaterThanOrEqual(140);
    expect(r.blockedMs).toBeLessThan(40);
    expect(lines).toEqual([]);
  });

  test('a block that ends with its span before the late tick fires is still charged to it', async () => {
    await wait(30);
    // begin, block and end in one synchronous stretch: the timer cannot fire in between.
    const id = monitor.begin('parse rows');
    busy(120);
    const r = monitor.end(id);
    expect(r.blockedMs).toBeGreaterThanOrEqual(80);
    await wait(40);
    expect(lines.some((l) => l.endsWith('during: parse rows'))).toBe(true);
  });

  test('a stall while no span is open is named as such', async () => {
    await wait(30);
    busy(120);
    await wait(40);
    expect(lines.some((l) => l.endsWith('during: none of the named jobs'))).toBe(true);
  });

  test('a span that starts after a stall is not charged for it', async () => {
    await wait(30);
    busy(120);
    const id = monitor.begin('later job');
    await wait(5);
    const r = monitor.end(id);
    expect(r.blockedMs).toBeLessThan(40);
  });

  test('a monitor that was never started charges nothing', async () => {
    const idle = new LoopStallMonitor({ tickMs: 20, reportMs: 50, now: () => Date.now(), log: (l) => lines.push(l) });
    const id = idle.begin('job');
    busy(60);
    expect(idle.end(id).blockedMs).toBe(0);
  });
});
