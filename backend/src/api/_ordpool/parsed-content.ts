import { performance } from 'perf_hooks';
import blocks from '../blocks';
import memPool from '../mempool';
import { IEsploraApi } from '../bitcoin/esplora-api.interface';
import { contentReader, ContentReader } from './content-reading';
import { EsploraBusyError } from './esplora-proxy-limits';

// HACK -- Ordpool: what the content routes read from a transaction, shared
// between requests for the same transaction and kept for the next ones.
//
// A result is kept with where its transaction was found, and used only while
// the transaction is still exactly there: the same object in the mempool (the
// same txid with another witness is another object), or a block that is still
// in the main chain. "Nothing found" in an existing transaction is a result
// like any other; a transaction that does not exist is asked for again.

/** From this many blocks on top, what a block holds counts as settled. */
export const SETTLED_DEPTH = 6;

export interface ParsedContentLimits {
  maxEntries: number;
  maxBytes: number;
  /** A larger result is not kept, and its transaction is read under the `large` limits. */
  maxEntryBytes: number;
  /** How long a result from a block that is not settled yet is used. */
  unsettledMs: number;
  /** One reading of a transaction with a large result at a time, and this long after the last one. */
  largeGapMs: number;
  /** Transactions remembered as having a large result. */
  maxLargeKnown: number;
}

export const PARSED_CONTENT_LIMITS: ParsedContentLimits = {
  maxEntries: 500,
  maxBytes: 64_000_000,
  maxEntryBytes: 8_000_000,
  unsettledMs: 10_000,
  largeGapMs: 5000,
  maxLargeKnown: 1000,
};

/** One way to read a transaction. The result holds copies only, never a view of the transaction: a small view keeps all of it in memory. */
export interface Reading<T> {
  kind: string;
  parse: (transaction: IEsploraApi.Transaction) => T;
  bytes: (result: T) => number;
}

/** What one request wants of a result. Kept on its own when the whole result is too large to keep. */
export interface Part<T, P> {
  name: string;
  of: (result: T) => P | undefined;
  bytes: (part: P) => number;
}

export interface ContentRequest<T, P, R> {
  reading: Reading<T>;
  part: Part<T, P>;
  txid: string;
  fetchTx: (txid: string) => Promise<IEsploraApi.Transaction | undefined>;
  /**
   * Makes the answer from the part. `settled`: its transaction is SETTLED_DEPTH
   * blocks deep, so the answer stays what it is. Until then a transaction can
   * still come with another witness, which its txid does not show.
   */
  use: (part: P, settled: boolean) => R | Promise<R>;
  /** Whether `use` is work of its own (building a preview) and needs a place even when nothing has to be read. */
  usesPlace: boolean;
}

type Origin = { object: number } | { height: number; hash: string; until: number };
interface Kept { value: unknown; bytes: number; origin: Origin }
interface Found<T> { value: T; settled: boolean }
interface Run { object: object | undefined; result: Promise<Found<unknown> | undefined> }

export class ParsedContent {
  private readonly kept = new Map<string, Kept>();
  private keptBytes = 0;
  private readonly running = new Map<string, Run>();
  private readonly large = new Set<string>();
  private largeRunning = false;
  private largeEndedAt = -Infinity;
  /** Numbers the mempool's transaction objects without keeping them in memory. */
  private readonly objectNumbers = new WeakMap<object, number>();
  private lastObjectNumber = 0;

  constructor(private readonly reader: ContentReader = contentReader, private readonly limits: ParsedContentLimits = PARSED_CONTENT_LIMITS) {}

  /** The answer `use` makes, or undefined when the transaction or the part does not exist. */
  async get<T, P, R>(request: ContentRequest<T, P, R>): Promise<R | undefined> {
    const { reading, part, txid, fetchTx, usesPlace } = request;
    const key = ownText(`${reading.kind}:${txid}`);
    const use = ({ value, settled }: Found<P | undefined>): R | Promise<R> | undefined => value === undefined ? undefined : request.use(value, settled);

    if (!usesPlace) {
      const ready = await this.find(key, part);
      if (ready) { return use(ready); }
    }
    if (!this.lookup(key, part) && !this.joinable(key)) { this.assertLargeAllowed(key); }

    // Registered only once this request has its place: nobody waits in the
    // queue of somebody else's share.
    let finish: ((result: Found<T> | undefined) => void) | undefined;
    let fail: ((error: unknown) => void) | undefined;
    let run: Run | undefined;
    let isLarge = false;
    try {
      return await this.reader.read<{ ready: Found<P | undefined> } | { transaction: IEsploraApi.Transaction }, R | undefined>(async (isOver) => {
        const ready = await this.find(key, part);
        if (ready) { return { ready }; }
        // The place was given back while this request waited for another one's
        // reading: nothing may be registered any more, nobody would undo it.
        if (isOver()) { return undefined; }
        this.assertLargeAllowed(key);
        isLarge = this.large.has(key);
        if (isLarge) { this.largeRunning = true; }
        run = { object: memPool.getMempool()[txid], result: new Promise<Found<unknown> | undefined>((resolve, reject) => { finish = resolve; fail = reject; }) };
        run.result.catch(() => undefined);
        this.running.set(key, run);
        const transaction = await fetchTx(txid);
        return transaction && { transaction };
      }, (source) => {
        if ('ready' in source) { return use(source.ready); }
        const value = reading.parse(source.transaction);
        const origin = this.originOf(source.transaction);
        const settled = origin !== undefined && isSettled(origin);
        this.keep(key, reading, part, value, origin);
        finish?.({ value, settled });
        return use({ value: part.of(value), settled });
      });
    } catch (error) {
      fail?.(error);
      throw error;
    } finally {
      finish?.(undefined);
      if (this.running.get(key) === run) { this.running.delete(key); }
      if (isLarge) { this.largeRunning = false; this.largeEndedAt = performance.now(); }
    }
  }

  /** Results kept now, and their size. */
  get size(): { entries: number; bytes: number } { return { entries: this.kept.size, bytes: this.keptBytes }; }

  /** A kept part, from the whole result or kept on its own. */
  private lookup<T, P>(key: string, part: Part<T, P>): Found<P | undefined> | undefined {
    const whole = this.valid(key);
    if (whole) { return { value: part.of(whole.value as T), settled: isSettled(whole.origin) }; }
    const own = this.valid(`${key}:${part.name}`);
    return own && { value: own.value as P | undefined, settled: isSettled(own.origin) };
  }

  /**
   * The part from what is kept, or from a reading of the same transaction that
   * is under way. The error of that reading is the error of everybody who
   * joined, except "busy": that is the share of the visitor who started it, so
   * the others look again and read for themselves.
   */
  private async find<T, P>(key: string, part: Part<T, P>): Promise<Found<P | undefined> | undefined> {
    for (;;) {
      const kept = this.lookup(key, part);
      if (kept) { return kept; }
      const run = this.joinable(key);
      if (!run) { return undefined; }
      try {
        const result = await run.result;
        return { value: result && part.of(result.value as T), settled: result?.settled === true };
      } catch (error) {
        if (!(error instanceof EsploraBusyError)) { throw error; }
      }
    }
  }

  /** The reading under way of the transaction as it is now. */
  private joinable(key: string): Run | undefined {
    const run = this.running.get(key);
    return run && run.object === memPool.getMempool()[key.slice(key.indexOf(':') + 1)] ? run : undefined;
  }

  private assertLargeAllowed(key: string): void {
    if (this.large.has(key) && (this.largeRunning || performance.now() - this.largeEndedAt < this.limits.largeGapMs)) {
      throw new EsploraBusyError('content');
    }
  }

  private keep<T, P>(key: string, reading: Reading<T>, part: Part<T, P>, value: T, origin: Origin | undefined): void {
    const bytes = reading.bytes(value);
    const isLarge = bytes > this.limits.maxEntryBytes;
    if (isLarge) {
      this.large.add(key);
      if (this.large.size > this.limits.maxLargeKnown) { this.large.delete(this.large.values().next().value as string); }
      this.largeEndedAt = performance.now();
    }
    if (!origin) { return; }
    if (!isLarge) {
      this.store(key, { value, bytes, origin });
      return;
    }
    const own = part.of(value);
    this.store(`${key}:${part.name}`, { value: own, bytes: own === undefined ? 0 : part.bytes(own), origin });
  }

  private store(key: string, entry: Kept): void {
    if (entry.bytes > this.limits.maxEntryBytes) { return; }
    this.drop(key);
    this.kept.set(key, entry);
    this.keptBytes += entry.bytes;
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= this.limits.maxEntries && this.keptBytes <= this.limits.maxBytes) { break; }
      this.drop(oldest);
    }
  }

  private drop(key: string): void {
    const entry = this.kept.get(key);
    if (!entry) { return; }
    this.kept.delete(key);
    this.keptBytes -= entry.bytes;
  }

  /** The entry when its transaction is still where it was found; it moves to the end, so the one unused for longest goes first. */
  private valid(key: string): Kept | undefined {
    const entry = this.kept.get(key);
    if (!entry) { return undefined; }
    if (!this.isStillThere(entry.origin, key.split(':')[1])) {
      this.drop(key);
      return undefined;
    }
    this.kept.delete(key);
    this.kept.set(key, entry);
    return entry;
  }

  /** Where a transaction was found; undefined when that cannot be checked later, so nothing is kept. */
  private originOf(transaction: IEsploraApi.Transaction): Origin | undefined {
    if (memPool.getMempool()[transaction.txid] as unknown === transaction) {
      let object = this.objectNumbers.get(transaction);
      if (object === undefined) {
        object = ++this.lastObjectNumber;
        this.objectNumbers.set(transaction, object);
      }
      return { object };
    }
    const { confirmed, block_height: height, block_hash: hash } = transaction.status ?? {};
    const depth = blocks.getCurrentBlockHeight() - (height ?? NaN);
    if (!confirmed || height === undefined || !hash || !(depth >= 0)) { return undefined; }
    return { height, hash, until: depth >= SETTLED_DEPTH ? Infinity : performance.now() + this.limits.unsettledMs };
  }

  private isStillThere(origin: Origin, txid: string): boolean {
    if ('object' in origin) {
      const now = memPool.getMempool()[txid];
      return now !== undefined && this.objectNumbers.get(now) === origin.object;
    }
    if (performance.now() >= origin.until || origin.height > blocks.getCurrentBlockHeight()) { return false; }
    // The backend holds the newest blocks; one below them has them all on top.
    const atHeight = blocks.getBlocks().find((block) => block.height === origin.height);
    return !atHeight || atHeight.id === origin.hash;
  }
}

function isSettled(origin: Origin): boolean {
  return 'until' in origin && origin.until === Infinity;
}

export const parsedContent = new ParsedContent();

/** A string with memory of its own. A cut from a longer one (a request path, a witness) would keep all of that. */
export function ownText(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}
