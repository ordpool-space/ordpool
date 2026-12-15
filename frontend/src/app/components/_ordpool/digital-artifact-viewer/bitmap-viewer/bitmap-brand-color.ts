/**
 * Ordpool's bitcoin orange as the theme defines it (`--primary`), with the
 * brand value as fallback. The 2D drawing and the 3D scene both read it
 * here, so the two drawings of one bitmap are always the same colour.
 * `renderBitmapSvg` otherwise falls back to bitlodo's #F7931A, the
 * reference implementation's slightly duller orange.
 */
export const bitmapBrandOrange = (): string =>
  getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#FF9900';
