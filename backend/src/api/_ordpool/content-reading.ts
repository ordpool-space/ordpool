import { ClassLimits, currentEsploraClient, EsploraBusyError, EsploraProxyLimiter, visitorIsGone } from './esplora-proxy-limits';
import { runForVisitor, VisitorWork } from './visitor-work';

// HACK -- Ordpool: how the content routes (/content, /preview, /stamp-content,
// /atomical-content) get from a txid to what they answer with. One place
// covers fetching the transaction, reading it and building the answer from it,
// wherever the transaction comes from: reading runs on the main thread and is
// the larger part of the work for a transaction that is already in the mempool.
//
// A request that waits for a place holds ids only, never a transaction or
// anything read from one. Whoever needs a second transaction (a delegate)
// returns its id from the first reading and asks again with it.

export interface ContentReadingLimits extends ClassLimits {
  /**
   * Longest time a place is held, whatever the request is waiting for: an
   * Esplora slot, Esplora's answer or the reading. A request to Esplora that
   * is still under way is cut off then.
   */
  maxHoldMs: number;
}

/**
 * Four visitors at their share fill the class. A page asks for a dozen
 * contents at once; those over the share of its visitor wait for a place.
 */
export const CONTENT_READING_LIMITS: ContentReadingLimits = { concurrency: 12, perClient: 3, maxWaitMs: 5000, maxQueue: 200, maxHoldMs: 30_000 };

export class ContentReader {
  readonly limiter: EsploraProxyLimiter<'content'>;
  private lastTurn: Promise<void> = Promise.resolve();

  constructor(private readonly limits: ContentReadingLimits = CONTENT_READING_LIMITS) {
    this.limiter = new EsploraProxyLimiter({ content: limits });
  }

  /**
   * Fetch a transaction and read it, holding one place for the visitor of the
   * current request (`esploraClientContext`) from before the fetch until
   * `readTx` is done. Undefined when there is no such transaction.
   * EsploraBusyError when no place became free in time. Outside a request, the
   * backend's own work, no place is taken.
   *
   * `fetchTx` may wait for something else first; `isOver` tells it whether the
   * place is already given back.
   */
  async read<Tx, R>(fetchTx: (isOver: () => boolean) => Promise<Tx | undefined>, readTx: (transaction: Tx) => R | Promise<R>): Promise<R | undefined> {
    const client = currentEsploraClient();
    if (client === undefined) { return this.fetchAndRead(fetchTx, readTx, () => false); }

    const release = await this.limiter.acquire('content', client).granted;
    if (!release) { throw new EsploraBusyError('content'); }
    let over = false;
    const end = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Nobody is left to read the answer, so nothing is fetched for it.
      if (visitorIsGone()) { throw new EsploraBusyError('content'); }
      const tooLong = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`reading a transaction took longer than ${this.limits.maxHoldMs} ms`)), this.limits.maxHoldMs);
      });
      return await Promise.race([runForVisitor(new VisitorWork(end.signal), () => this.fetchAndRead(fetchTx, readTx, () => over)), tooLong]);
    } finally {
      over = true;
      end.abort();
      clearTimeout(timer);
      release();
    }
  }

  /** A transaction that comes after the place is given back is not read any more. */
  private async fetchAndRead<Tx, R>(fetchTx: (isOver: () => boolean) => Promise<Tx | undefined>, readTx: (transaction: Tx) => R | Promise<R>, isOver: () => boolean): Promise<R | undefined> {
    const transaction = await fetchTx(isOver);
    if (transaction === undefined) { return undefined; }
    return this.inTurn(() => isOver() ? undefined : readTx(transaction));
  }

  /**
   * Run `reading` in its own turn of the event loop, so everything else the
   * process does gets its turn between two readings. The next one follows as
   * soon as `reading` has returned: what it still awaits holds up nobody else.
   */
  private async inTurn<R>(reading: () => R | Promise<R>): Promise<R> {
    const previous = this.lastTurn;
    let returned!: () => void;
    this.lastTurn = new Promise((resolve) => { returned = resolve; });
    await previous;
    await new Promise((next) => setImmediate(next));
    let result: R | Promise<R>;
    try {
      result = reading();
    } finally {
      returned();
    }
    return result;
  }
}

export const contentReader = new ContentReader();
