/** How the next block is drawn: the 3D cube field, or the classic flat WebGL drawing. */
export type MempoolView = '3d' | 'classic';

/** localStorage key of the reader's own choice. */
export const MEMPOOL_VIEW_KEY = 'ordpool-mempool-view';

/** Reads the reader's own choice; null when they never made one or storage is unavailable. */
export function storedMempoolView(storage: Pick<Storage, 'getItem'> | null): MempoolView | null {
  try {
    const v = storage?.getItem(MEMPOOL_VIEW_KEY);
    return v === '3d' || v === 'classic' ? v : null;
  } catch {
    // Storage can throw in a private window or with site data blocked.
    return null;
  }
}

export function storeMempoolView(storage: Pick<Storage, 'setItem'> | null, view: MempoolView): void {
  try {
    storage?.setItem(MEMPOOL_VIEW_KEY, view);
  } catch {
    // Storage can throw in a private window or with site data blocked; the
    // choice then holds for this page only.
  }
}

/**
 * The view a reader starts with: their own choice when they made one, else
 * 3D where the device has WebGL2 (the 3D view's renderer needs it), else the
 * classic drawing.
 */
export function initialMempoolView(stored: MempoolView | null, hasWebGL2: boolean): MempoolView {
  if (stored === 'classic') return 'classic';
  if (!hasWebGL2) return 'classic';
  return '3d';
}

/** Whether this browser hands out a WebGL2 context. */
export function detectWebGL2(doc: Document = document): boolean {
  try {
    const canvas = doc.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    // Hand the probe's context back at once; browsers cap live contexts.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}
