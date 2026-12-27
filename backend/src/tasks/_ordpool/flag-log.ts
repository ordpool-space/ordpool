import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** A transaction whose flags changed: its txid, the flags before and after, each exactly as it stands in the stored JSON, a number as a number. */
export type FlagChange = [txid: string, before: string | number, after: string | number];

/** The two tables that keep flags, and the column each keeps them in: the transactions of a block, and those of its expected block (the template). */
export const FLAG_COLUMNS = { blocks_summaries: 'transactions', blocks_templates: 'template' } as const;
export type FlagLogTable = keyof typeof FLAG_COLUMNS;

/** One recalculated block as the log keeps it, one line of JSON per block. */
export interface FlagLogEntry {
  /** Named only for a template; an entry without it belongs to `blocks_summaries`. */
  table?: 'blocks_templates';
  height: number;
  hash: string;
  /** The version of the row before and after. */
  from: number;
  to: number;
  /** sha256 of the stored transactions, before and after. */
  before: string;
  after: string;
  changes: FlagChange[];
}

/** An entry without its changes, which stay in the file until they are needed. */
export type LoggedBlock = Omit<FlagLogEntry, 'changes'> & { offset: number; length: number };

export const tableOf = ({ table }: Pick<FlagLogEntry, 'table'>): FlagLogTable => table ?? 'blocks_summaries';

/** Stands behind a line that was only half written. */
const CUT = '{"cut":true}';

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The stored text a block had before: puts the old flags of the log back into
 * the new text. The recalculation proves each block with it before it is
 * written, and `KIND=flags-undo` takes the block back with it.
 */
export function undoChanges(text: string, changes: FlagChange[]): string {
  const transactions = JSON.parse(text) as { txid: string; flags: string | number }[];
  const byTxid = new Map(transactions.map((tx) => [tx.txid, tx]));
  for (const [txid, before, after] of changes) {
    const tx = byTxid.get(txid);
    if (!tx) { throw new Error(`the log names ${txid}, which the summary does not hold`); }
    if (tx.flags !== after) { throw new Error(`the flags of ${txid} are ${JSON.stringify(tx.flags)}, not ${JSON.stringify(after)} as logged`); }
    tx.flags = before;
  }
  return JSON.stringify(transactions);
}

function parseEntry(line: string): FlagLogEntry | null {
  let entry: FlagLogEntry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const isHash = (value: unknown): boolean => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  const isFlags = (value: unknown): boolean => typeof value === 'string' || typeof value === 'number';
  const valid = entry !== null && typeof entry === 'object'
    && (entry.table === undefined || entry.table === 'blocks_templates')
    && [entry.height, entry.from, entry.to].every(Number.isInteger)
    && [entry.hash, entry.before, entry.after].every(isHash)
    && Array.isArray(entry.changes)
    && entry.changes.every((c) => Array.isArray(c) && c.length === 3 && isHash(c[0]) && isFlags(c[1]) && isFlags(c[2]));
  return valid ? entry : null;
}

/** Appends the recalculated blocks to a file that only its owner can read. */
export class FlagLogWriter {
  private constructor(readonly path: string, private readonly file: fs.promises.FileHandle) {}

  static async open(file: string): Promise<FlagLogWriter> {
    let handle: fs.promises.FileHandle;
    let created = true;
    try {
      handle = await fs.promises.open(file, 'ax+', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') { throw e; }
      created = false;
      handle = await fs.promises.open(file, 'a+');
    }
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) {
      await handle.close();
      throw new Error(`${file} is not a file with the permissions 600`);
    }
    if (created) {
      const folder = await fs.promises.open(path.dirname(file), 'r');
      try { await folder.sync(); } finally { await folder.close(); }
    }
    return new FlagLogWriter(file, handle);
  }

  /** Marks a last line that an earlier run only half wrote. Only the run that holds the lock of the database may call it. */
  async markCut(): Promise<void> {
    const { size } = await this.file.stat();
    if (size === 0) { return; }
    let tail = '';
    for (let length = Math.min(size, 65_536); ; length = Math.min(size, length * 2)) {
      const { buffer } = await this.file.read(Buffer.alloc(length), 0, length, size - length);
      const from = buffer.lastIndexOf('\n', -2);
      if (from !== -1 || length === size) { tail = buffer.toString('utf8', from + 1); break; }
    }
    const ended = tail.endsWith('\n');
    const line = ended ? tail.slice(0, -1) : tail;
    if (ended && (line === CUT || parseEntry(line))) { return; }
    await this.write(`${ended ? '' : '\n'}${CUT}\n`);
  }

  async append(entry: FlagLogEntry): Promise<void> {
    await this.write(`${JSON.stringify(entry)}\n`);
  }

  async close(): Promise<void> { await this.file.close(); }

  /** Returns once the disk has it. */
  private async write(text: string): Promise<void> {
    await this.file.appendFile(text);
    await this.file.sync();
  }
}

/** Reads what a `FlagLogWriter` wrote. */
export class FlagLogReader {
  private constructor(readonly path: string, private readonly file: fs.promises.FileHandle) {}

  static async open(file: string): Promise<FlagLogReader> {
    return new FlagLogReader(file, await fs.promises.open(file, 'r'));
  }

  /**
   * Every entry of the file by block hash, in the order of the file. A line that
   * cannot be read is only accepted where a run was cut off: at the end of the
   * file, or before the mark the next run set. That mark can have been cut off
   * itself.
   */
  async blocks(): Promise<Map<string, LoggedBlock[]>> {
    const blocks = new Map<string, LoggedBlock[]>();
    let unread = 0;
    let number = 0;
    for await (const { text, offset, length } of this.lines()) {
      number++;
      if (text === CUT) { unread = 0; continue; }
      const entry = parseEntry(text);
      if (unread && !(entry === null && CUT.startsWith(text))) { throw new Error(`line ${unread} of ${this.path} cannot be read`); }
      if (!entry) { unread ||= number; continue; }
      const { changes: _changes, ...block } = entry;
      const known = blocks.get(entry.hash);
      const logged = { ...block, offset, length };
      if (known) { known.push(logged); } else { blocks.set(entry.hash, [logged]); }
    }
    return blocks;
  }

  async changes({ offset, length }: LoggedBlock): Promise<FlagChange[]> {
    const { buffer } = await this.file.read(Buffer.alloc(length), 0, length, offset);
    const entry = parseEntry(buffer.toString('utf8'));
    if (!entry) { throw new Error(`${this.path} changed while it was read`); }
    return entry.changes;
  }

  async close(): Promise<void> { await this.file.close(); }

  /** The lines with their place in the file in bytes; the text after the last line break counts as one. */
  private async *lines(): AsyncGenerator<{ text: string; offset: number; length: number }> {
    let parts: Buffer[] = [];
    let offset = 0;
    const take = (): { text: string; offset: number; length: number } => {
      const line = Buffer.concat(parts);
      parts = [];
      return { text: line.toString('utf8'), offset, length: line.length };
    };
    for await (const chunk of this.file.createReadStream({ start: 0, autoClose: false }) as AsyncIterable<Buffer>) {
      let from = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
        parts.push(chunk.subarray(from, end));
        const line = take();
        yield line;
        offset += line.length + 1;
        from = end + 1;
      }
      if (from < chunk.length) { parts.push(chunk.subarray(from)); }
    }
    if (parts.length) { yield take(); }
  }
}
