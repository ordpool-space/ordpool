import { performance } from 'perf_hooks';

// HACK -- Ordpool: lets a long synchronous loop hand the event loop back
// between chunks. The hourly indexer walks every indexed block in plain JS
// loops (chain validation, difficulty adjustments, price linking); run in one
// go, each such loop blocks websocket pushes, HTTP answers and the mempool
// update for its whole duration (see loop-stall-monitor.ts).
//
// Usage inside an async loop:
//   const yielder = new LoopYielder();
//   for (const row of rows) {
//     if (yielder.due()) { await yielder.yield(); }
//     ...
//   }
// The loop's result is unchanged; only its continuation is split across
// event-loop turns.

export class LoopYielder {
  /** The clock is read once every CHECK_EVERY calls to `due`, so `due` stays cheap in a tight loop. */
  static readonly CHECK_EVERY = 256;

  private calls = 0;
  private since: number;

  /**
   * @param budgetMs how long the loop may run before it yields (ms)
   * @param now the clock (ms)
   */
  constructor(
    private readonly budgetMs = 20,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.since = this.now();
  }

  /** True when the loop has run for `budgetMs` or more since it last yielded. */
  due(): boolean {
    if (++this.calls % LoopYielder.CHECK_EVERY !== 0) {
      return false;
    }
    return this.now() - this.since >= this.budgetMs;
  }

  /**
   * Resolves from a timer on a later event-loop turn, so due timers and
   * pending I/O callbacks run before the loop continues. A timer rather than
   * `setImmediate`: an immediate queued from an I/O callback runs in the same
   * turn's check phase, before any timer gets a chance.
   */
  async yield(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    this.since = this.now();
  }
}
