import { OrdpoolPreference, PreferenceStore } from './ordpool-preference';

function memoryStore(initial: Record<string, string> = {}): PreferenceStore & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getValue: (k) => map.get(k) ?? null,
    setValue: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

const pref = new OrdpoolPreference<'a' | 'b' | 'c'>('ordpool-test-preference', ['a', 'b', 'c'], 'a');

describe('OrdpoolPreference', () => {
  it('reads the default when the reader chose nothing, and stores nothing for it', () => {
    const store = memoryStore();
    expect(pref.read(store)).toBe('a');
    expect(store.map.size).toBe(0);
  });

  it('stores a choice other than the default under its key', () => {
    const store = memoryStore();
    pref.write(store, 'b');
    expect(store.map.get('ordpool-test-preference')).toBe('b');
    expect(pref.read(store)).toBe('b');
  });

  it('removes the key when the reader picks the default again', () => {
    const store = memoryStore({ 'ordpool-test-preference': 'c' });
    pref.write(store, 'a');
    expect(store.map.has('ordpool-test-preference')).toBe(false);
    expect(pref.read(store)).toBe('a');
  });

  it('reads a value outside the list as the default', () => {
    expect(pref.read(memoryStore({ 'ordpool-test-preference': 'd' }))).toBe('a');
    expect(pref.read(memoryStore({ 'ordpool-test-preference': '' }))).toBe('a');
    expect(pref.read(memoryStore({ 'ordpool-test-preference': 'B' }))).toBe('a');
  });
});
