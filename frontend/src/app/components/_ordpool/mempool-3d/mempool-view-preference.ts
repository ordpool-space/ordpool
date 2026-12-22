import { OrdpoolPreference } from '@components/_ordpool/preferences/ordpool-preference';

/** How the next block is drawn: the 3D cube field, or the classic flat WebGL drawing. */
export type MempoolView = '3d' | 'classic';

/**
 * The reader's choice between 3D and the classic drawing. Only 'classic' is
 * ever stored: 3D is the default where the device can draw it.
 */
export const MEMPOOL_VIEW_PREFERENCE = new OrdpoolPreference<MempoolView>('ordpool-block-view-preference', ['3d', 'classic'], '3d');

/**
 * The view a reader starts with: their own choice when they made one, else
 * 3D where the device has WebGL2 (the 3D view's renderer needs it), else the
 * classic drawing.
 */
export function initialMempoolView(chosen: MempoolView, hasWebGL2: boolean): MempoolView {
  if (chosen === 'classic') return 'classic';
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
