import { historyEntryTxid, readWalletHistory, WalletHistoryEntry, WalletHistoryStorage } from 'ordpool-sdk';

/** A name longer than this is shortened in the middle, so its ending stays readable. */
const MAX_NAME_LENGTH = 40;

/** A file name as the list shows it: without a path, on one line, shortened. */
export function shownFileName(name: string): string {
  const plain = (name.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const chars = [...plain];
  return chars.length <= MAX_NAME_LENGTH ? plain : `${chars.slice(0, 24).join('')}…${chars.slice(-15).join('')}`;
}

/**
 * Whether both are the same inscribe: the same content, paid from the same
 * coin, so only one of them can ever confirm. The SDK stores a second entry
 * when the wallet replaced the first transaction.
 */
const isSameInscribe = (a: WalletHistoryEntry, b: WalletHistoryEntry): boolean => a.kind === 'inscribe' && b.kind === 'inscribe'
  && a.contentId !== undefined && a.contentId === b.contentId && (a.commitInputs ?? []).some((coin) => b.commitInputs?.includes(coin));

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
   * `storage`, which also names the inscribe it stores for the first time:
   * like the entry of the same inscribe, or else as `current()` tells. The entry
   * comes first, because `current()` can already be about the next file. Names
   * whose entry is gone are dropped with it.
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
          const entries = readWalletHistory(history).filter((e) => e.kind === 'inscribe');
          const name = current();
          const names = this.read();
          const next = Object.fromEntries(entries.flatMap((entry): [string, string][] => {
            const txid = historyEntryTxid(entry);
            const before = entries.filter((e) => isSameInscribe(e, entry)).map((e) => names[historyEntryTxid(e)]).find(Boolean);
            const shown = names[txid] ?? (known === null || known.has(txid) ? undefined : before ?? name);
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
