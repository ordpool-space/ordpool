import { initialMempoolView, MEMPOOL_VIEW_PREFERENCE } from './mempool-view-preference';

describe('mempool view preference', () => {
  it('starts in 3D where WebGL2 is there and the reader chose nothing', () => {
    expect(initialMempoolView('3d', true)).toBe('3d');
  });

  it('starts classic without WebGL2, whatever was chosen', () => {
    expect(initialMempoolView('3d', false)).toBe('classic');
    expect(initialMempoolView('classic', false)).toBe('classic');
  });

  it('keeps the reader\'s choice of the classic drawing', () => {
    expect(initialMempoolView('classic', true)).toBe('classic');
  });

  it('is kept under its ordpool key with 3D as the default', () => {
    expect(MEMPOOL_VIEW_PREFERENCE.key).toBe('ordpool-block-view-preference');
    expect(MEMPOOL_VIEW_PREFERENCE.defaultValue).toBe('3d');
  });
});
