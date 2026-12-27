import { PoolConnection } from 'mysql2/promise';
import { RowDataPacket } from 'mysql2/typings/mysql';

import config from '../../config';
import DB, { TransactionQuery } from '../../database';

/**
 * A run over stored blocks on one database connection that holds the lock of
 * the run: no second run starts beside it, the lock is gone when the process
 * is, and when the connection breaks, the open block is undone and the run ends.
 */
export abstract class LockedRun {
  private connection!: PoolConnection;

  constructor(
    /** false: every transaction is rolled back after its work is done. */
    private readonly commits: boolean,
    protected readonly stop: AbortSignal,
    private readonly say: (line: string) => void,
    /** false: the run only reads, so it may go on beside one that writes. */
    private readonly locks = true,
  ) {}

  async run(): Promise<'complete' | 'stopped'> {
    this.connection = await (await DB.getPool()).getConnection();
    try {
      if (this.locks) {
        const [lock] = await this.query<RowDataPacket[]>(`SELECT GET_LOCK(CONCAT(DATABASE(), '.ordpool_recalculation'), 0) AS got`);
        if (lock.got !== 1) { throw new Error('another recalculation is running'); }
      }
      return await this.runLocked();
    } finally {
      // Ends an open transaction and frees the lock, also where the server no longer answers.
      this.connection.destroy();
    }
  }

  protected abstract runLocked(): Promise<'complete' | 'stopped'>;

  protected readonly query: TransactionQuery = async (sql, params) =>
    (await this.connection.query({ sql, timeout: config.DATABASE.TIMEOUT }, params))[0] as never;

  /**
   * One transaction on the connection of the run, at most three times when it
   * meets the backend in a deadlock or waits too long for a row. Any other
   * error ends the run, which closes the connection and thereby undoes it.
   */
  protected async transaction<R>(work: (query: TransactionQuery) => Promise<R>): Promise<R> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.query('START TRANSACTION');
        const result = await work(this.query);
        await this.query(this.commits ? 'COMMIT' : 'ROLLBACK');
        return result;
      } catch (e) {
        const errno = (e as { errno?: number }).errno;
        if ((errno !== 1213 && errno !== 1205) || attempt === 3) { throw e; }
        await this.query('ROLLBACK');
        this.say(`the backend held a row, attempt ${attempt} of 3`);
      }
    }
  }

  /** Ends early when a signal comes. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stop.aborted) { resolve(); return; }
      const end = (): void => { clearTimeout(timer); this.stop.removeEventListener('abort', end); resolve(); };
      const timer = setTimeout(end, ms);
      this.stop.addEventListener('abort', end);
    });
  }
}
