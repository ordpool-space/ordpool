import { initialMempoolView, MEMPOOL_VIEW_KEY, storedMempoolView, storeMempoolView } from './mempool-view-preference';

describe('mempool view preference', () => {
  it('starts in 3D where WebGL2 is there and the reader chose nothing', () => {
    expect(initialMempoolView(null, true)).toBe('3d');
  });

  it('starts classic without WebGL2, whatever was stored', () => {
    expect(initialMempoolView(null, false)).toBe('classic');
    expect(initialMempoolView('3d', false)).toBe('classic');
  });

  it('keeps the reader\'s own choice', () => {
    expect(initialMempoolView('classic', true)).toBe('classic');
    expect(initialMempoolView('3d', true)).toBe('3d');
  });

  it('stores and reads the choice under its key', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
    storeMempoolView(storage, 'classic');
    expect(map.get(MEMPOOL_VIEW_KEY)).toBe('classic');
    expect(storedMempoolView(storage)).toBe('classic');
  });

  it('reads anything else as no choice, and survives storage that throws', () => {
    expect(storedMempoolView({ getItem: () => 'flat' })).toBeNull();
    expect(storedMempoolView({ getItem: () => { throw new Error('blocked'); } })).toBeNull();
    expect(() => storeMempoolView({ setItem: () => { throw new Error('blocked'); } }, '3d')).not.toThrow();
  });
});
