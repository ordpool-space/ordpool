import { performance } from 'perf_hooks';
import logger from '../../logger';

// HACK -- Ordpool: a passive measuring instrument for event-loop stalls. It
// changes no behaviour: a timer ticks every TICK_MS and measures how late it
// fires. Lateness is time the loop could not run anything else, so it is
// charged to the named spans (jobs) that were active while it built up.
//
// A synchronous block that starts and ends inside one span (rows parsed in the
// socket handler, JSON built after them) is often over before the late tick
// fires. So `begin` and `end` settle the lateness up to that moment too: what
// built up while a span was open is charged to it even when the span has ended
// by the time the tick runs.

export interface StallMonitorOptions {
  /** How often the drift timer is due (ms). */
  tickMs: number;
  /** A stall at least this long gets its own journal line (ms). */
  reportMs: number;
  now(): number;
  log(line: string): void;
}

export interface SpanResult {
  /** Wall time from begin to end (ms). */
  durationMs: number;
  /** Event-loop stall that built up while the span was open (ms). */
  blockedMs: number;
}

interface OpenSpan { label: string; started: number; blockedMs: number }

export class LoopStallMonitor {
  private readonly open = new Map<number, OpenSpan>();
  private nextId = 1;
  /** When the drift timer is next due. */
  private due = 0;
  /** Lateness up to this time is already charged. */
  private settledUntil = 0;
  /** Labels that were charged since the last tick, for the stall line. */
  private chargedLabels = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly opts: StallMonitorOptions = {
    tickMs: 20,
    reportMs: 50,
    now: () => performance.now(),
    log: (line) => logger.info(line, 'Ordpool'),
  }) {}

  /** Starts the drift timer. The timer does not keep the process alive. */
  start(): void {
    if (this.timer) { return; }
    const now = this.opts.now();
    this.due = now + this.opts.tickMs;
    this.settledUntil = now;
    this.timer = setInterval(() => this.tick(), this.opts.tickMs);
    this.timer.unref?.();
  }

  /** The clock the monitor measures with (ms). */
  clock(): number {
    return this.opts.now();
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); }
    this.timer = undefined;
  }

  begin(label: string): number {
    this.settle(this.opts.now());
    const id = this.nextId++;
    this.open.set(id, { label, started: this.opts.now(), blockedMs: 0 });
    return id;
  }

  end(id: number): SpanResult {
    const now = this.opts.now();
    this.settle(now);
    const span = this.open.get(id);
    this.open.delete(id);
    if (!span) { return { durationMs: 0, blockedMs: 0 }; }
    return { durationMs: now - span.started, blockedMs: span.blockedMs };
  }

  /** Runs `fn` as a span named `label`. */
  async span<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const id = this.begin(label);
    try {
      return await fn();
    } finally {
      this.end(id);
    }
  }

  /** The drift timer: settles, and names a stall of `reportMs` or more. */
  tick(): void {
    const now = this.opts.now();
    const late = now - this.due;
    this.settle(now);
    if (late >= this.opts.reportMs) {
      const labels = [...this.chargedLabels].sort().join(', ') || 'none of the named jobs';
      this.opts.log(`ordpool loop stall ${Math.round(late)}ms ending ${new Date().toISOString()} during: ${labels}`);
    }
    this.chargedLabels.clear();
    this.due = now + this.opts.tickMs;
  }

  /** Charges the lateness that built up since it was last settled to every open span. */
  private settle(now: number): void {
    // Not started: no drift timer, nothing to measure against.
    if (!this.timer) { return; }
    const from = Math.max(this.due, this.settledUntil);
    const late = now - from;
    if (late > 0) {
      for (const span of this.open.values()) {
        span.blockedMs += late;
        this.chargedLabels.add(span.label);
      }
    }
    this.settledUntil = Math.max(this.settledUntil, now);
  }
}

export default new LoopStallMonitor();
