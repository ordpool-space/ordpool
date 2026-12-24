import { AsyncLocalStorage } from 'async_hooks';

// HACK -- Ordpool: what the backend asks of Esplora for a visitor. Such a
// request has a total duration, which covers an answer that never comes and
// one that comes in small pieces (axios' `timeout` ends only the first), and
// it is cut off at the end of it, so Esplora is rid of it too. The backend's
// own work (mempool sync, indexer, statistics) is not under it.

/** The total duration of one Esplora request for a visitor, whatever `ESPLORA.REQUEST_TIMEOUT` says. */
export const VISITOR_FETCH = { maxMs: 30_000 };

/** A signal that fires with the first of `signals`. */
export function firstOf(...signals: (AbortSignal | null | undefined)[]): AbortSignal {
  const present = signals.filter((signal): signal is AbortSignal => !!signal);
  // why: Node has AbortSignal.any, the DOM types of this TypeScript version do not.
  return (AbortSignal as unknown as { any(signals: AbortSignal[]): AbortSignal }).any(present);
}

export class VisitorWork {
  private running = 0;
  private idle: (() => void)[] = [];

  /**
   * `signal` ends the requests early, `isGone` tells whether the visitor has
   * closed the connection. Work inside `outer` is under its signal and its
   * visitor too.
   */
  constructor(private readonly signal?: AbortSignal, private readonly gone: () => boolean = () => false, private readonly outer?: VisitorWork) {}

  isGone(): boolean {
    return this.gone() || this.outer?.isGone() === true;
  }

  within(outer: VisitorWork | undefined): VisitorWork {
    return outer ? new VisitorWork(this.signal, () => this.isGone(), outer) : this;
  }

  async fetch<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.outer) { return this.outer.fetch((signal) => send(firstOf(signal, this.signal))); }
    const deadline = AbortSignal.timeout(VISITOR_FETCH.maxMs);
    this.running++;
    try {
      return await send(firstOf(this.signal, deadline));
    } finally {
      if (--this.running === 0) { this.idle.splice(0).forEach((then) => then()); }
    }
  }

  /** Runs `then` once no request is under way, at once if none is. */
  whenIdle(then: () => void): void {
    if (this.running === 0) { then(); } else { this.idle.push(then); }
  }
}

const current = new AsyncLocalStorage<VisitorWork>();

/** Runs `fn` as work for a visitor. Inside other such work the signal and the visitor of that one hold on. */
export function runForVisitor<T>(work: VisitorWork, fn: () => T): T {
  return current.run(work.within(current.getStore()), fn);
}

/** Whether the code runs for a visitor. */
export function isForVisitor(): boolean {
  return current.getStore() !== undefined;
}

/** Whether the code runs for a visitor who has closed the connection. A loop over blocks asks before each one. */
export function visitorHasLeft(): boolean {
  return current.getStore()?.isGone() === true;
}

/** Sends one request to Esplora, with a deadline if it is for a visitor. */
export function fetchForCaller<T>(send: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  const work = current.getStore();
  return work ? work.fetch(send) : send();
}

/**
 * Visitors who ask for the same thing at the same time share one computation.
 * Nothing is kept once it has ended, and the backend's own work never joins one
 * of a visitor.
 */
export class SharedVisitorWork {
  private readonly running = new Map<string, Promise<unknown>>();

  run<T>(key: string, compute: () => Promise<T>): Promise<T> {
    if (!isForVisitor()) { return compute(); }
    const shared = this.running.get(key) as Promise<T> | undefined;
    if (shared) { return shared; }
    const started = compute().finally(() => { this.running.delete(key); });
    this.running.set(key, started);
    return started;
  }
}
