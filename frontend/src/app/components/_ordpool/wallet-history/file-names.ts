import { historyEntryTxid, readWalletHistory, WalletHistoryStorage } from 'ordpool-sdk';

/** A name longer than this is shortened in the middle, so its ending stays readable. */
const MAX_NAME_LENGTH = 40;

/** A file name as the list shows it: without a path, on one line, shortened. */
export function shownFileName(name: string): string {
  const plain = (name.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const chars = [...plain];
  return chars.length <= MAX_NAME_LENGTH ? plain : `${chars.slice(0, 24).join('')}…${chars.slice(-15).join('')}`;
}

/**
 * The names of the inscribed files, by the id of the first transaction. They
 * are in no transaction and in no history entry, and they never leave this
 * browser. A name is a convenience: without a readable or writable storage the
 * list shows the inscription without one.
 */
export class FileNames {
  constructor(private readonly open: () => Storage, private readonly key: string) {}

  read(): Record<string, string> {
    try {
      const value: unknown = JSON.parse(this.open().getItem(this.key) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
    } catch (err) {
      console.error('[wallet history] the file names cannot be read:', err);
      return {};
    }
  }

  /**
   * `storage`, which also names the inscribe it stores for the first time after
   * `current()` told a name. Names whose entry is gone are dropped with it.
   */
  naming(storage: WalletHistoryStorage, current: () => string | null): WalletHistoryStorage {
    return {
      ...storage,
      save: async (history) => {
        // The history is saved whatever happens to a name: it holds signed transactions.
        let known: Set<string> | null = null;
        try {
          known = new Set(readWalletHistory(await storage.load()).map(historyEntryTxid));
        } catch (err) {
          console.error('[wallet history] the new inscription gets no file name, the history cannot be read:', err);
        }
        await storage.save(history);
        try {
          const entries = readWalletHistory(history).filter((e) => e.kind === 'inscribe').map(historyEntryTxid);
          const name = current();
          const names = this.read();
          const next = Object.fromEntries(entries.flatMap((txid): [string, string][] => {
            const shown = names[txid] ?? (known === null || known.has(txid) ? undefined : name);
            return shown ? [[txid, shown]] : [];
          }));
          this.open().setItem(this.key, JSON.stringify(next));
        } catch (err) {
          console.error('[wallet history] the file name cannot be stored:', err);
        }
      },
    };
  }
}
