/** What a preference needs of `StorageService`, which wraps localStorage and catches its failures. */
export interface PreferenceStore {
  getValue(key: string): string | null;
  setValue(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * One of a reader's display settings, kept in their browser and nowhere else.
 *
 * Data-sparing by construction: a value is stored only when the reader picks
 * something other than the default; picking the default removes the key, so
 * a reader who never changes anything leaves nothing behind. Only values from
 * the fixed list are ever read or written; anything else reads as the
 * default. Keys follow `ordpool-<topic>-preference`, next to upstream's
 * `-preference` keys.
 */
export class OrdpoolPreference<T extends string> {
  constructor(
    readonly key: string,
    private readonly allowed: readonly T[],
    readonly defaultValue: T,
  ) {}

  /** The reader's choice, or the default when they made none or the stored value is not one of the list. */
  read(store: PreferenceStore): T {
    const value = store.getValue(this.key);
    return this.allowed.find((v) => v === value) ?? this.defaultValue;
  }

  /** Keeps `value` as the reader's choice; the default clears it. */
  write(store: PreferenceStore, value: T): void {
    if (value === this.defaultValue) {
      store.removeItem(this.key);
    } else {
      store.setValue(this.key, value);
    }
  }
}
