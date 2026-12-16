import { mainLoopRetry } from '../api/_ordpool/main-loop-retry';
import { EsploraNotReadyError, READYZ_POLL_MS } from '../api/_ordpool/rbitcoin-readiness';

/**
 * What runMainUpdateLoop does after an exception: the log level, the delay
 * before the next run, and whether the mempool is marked out of sync.
 * Upstream mempool: the first four failures in a row log at debug, from the
 * fifth on at warn and the mempool is out of sync; the retry follows after
 * the retry interval. A closed rbitcoin readiness gate is a known state with
 * its own log line (rbitcoin-readiness.ts), so it logs nothing and the loop
 * waits one /readyz poll.
 */
describe('mainLoopRetry', () => {
  const boom = new Error('socket hang up');

  it('a real error: debug for the first four in a row, warn with the stack from the fifth, retry after the interval', () => {
    for (const count of [1, 4]) {
      const r = mainLoopRetry(boom, count, 1);
      expect([r.level, r.delayMs, r.outOfSync]).toEqual(['debug', 1000, false]);
      expect(r.message).toContain(`(count: ${count}). Retrying in 1 sec. Reason: socket hang up.`);
    }
    const r = mainLoopRetry(boom, 5, 1);
    expect([r.level, r.delayMs, r.outOfSync]).toEqual(['warn', 1000, true]);
    expect(r.message).toContain('Stack trace: Error: socket hang up');
  });

  it('a closed readiness gate: no log line, retry after one readyz poll, out of sync from the fifth as for any failure', () => {
    for (const count of [1, 5, 900]) {
      const r = mainLoopRetry(new EsploraNotReadyError(), count, 1);
      expect([r.level, r.message, r.delayMs]).toEqual(['none', null, READYZ_POLL_MS]);
      expect(r.outOfSync).toBe(count >= 5);
    }
  });

  it('a value that is not an Error is still a real error', () => {
    const r = mainLoopRetry('upstream not ready', 5, 1);
    expect([r.level, r.delayMs]).toEqual(['warn', 1000]);
  });
});
