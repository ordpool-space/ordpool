import { expect, Locator } from '@playwright/test';

/**
 * The colours the eye sees on a rendered element (FAMILY_UX "Composite every
 * translucent layer before measuring contrast"): its text colour, and its
 * background composited over every ancestor up to the first opaque one.
 */
export interface RenderedPair {
  fg: [number, number, number];
  bg: [number, number, number];
}

export async function renderedPair(el: Locator): Promise<RenderedPair> {
  return el.evaluate((node) => {
    // Chromium reports rgb()/rgba(), and color(srgb r g b [/ a]) with channels from 0 to 1 for colours made by color-mix().
    const parse = (c: string): [number, number, number, number] => {
      const rgb = c.match(/^rgba?\(([^)]+)\)$/);
      const srgb = c.match(/^color\(srgb ([^)]+)\)$/);
      if (!rgb && !srgb) { throw new Error(`unreadable colour ${c}`); }
      const p = (rgb ?? srgb)[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      const k = srgb ? 255 : 1;
      return [p[0] * k, p[1] * k, p[2] * k, p.length > 3 ? p[3] : 1];
    };
    const layers: [number, number, number, number][] = [];
    for (let n: Element | null = node; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) { layers.push(c); }
      if (c[3] >= 1) { break; }
    }
    if (!layers.length || layers[layers.length - 1][3] < 1) {
      throw new Error('no opaque background behind the element');
    }
    let bg: [number, number, number] = layers[layers.length - 1].slice(0, 3) as [number, number, number];
    for (let i = layers.length - 2; i >= 0; i--) {
      const [r, g, b, a] = layers[i];
      bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
    }
    const [r, g, b, a] = parse(getComputedStyle(node).color);
    const fg: [number, number, number] = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
    return { fg, bg };
  });
}

/** WCAG 2 contrast ratio of two opaque sRGB colours. */
export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const lum = (c: [number, number, number]) => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The pair once it has stopped changing: two reads in a row agree. A button's
 * colours fade over Bootstrap's `.btn` transition, and a read during the fade
 * measures a colour nobody sees for long.
 */
export async function settledPair(el: Locator): Promise<RenderedPair> {
  let last = '';
  let pair: RenderedPair | null = null;
  await expect.poll(async () => {
    pair = await renderedPair(el);
    const now = JSON.stringify(pair);
    const settled = now === last;
    last = now;
    return settled;
  }, { intervals: [100] }).toBe(true);
  return pair as unknown as RenderedPair;
}

/** Bitcoin orange, the ground of a chosen control (`--primary`). */
export const BITCOIN_ORANGE: [number, number, number] = [255, 153, 0];

/**
 * A brand control pair (FAMILY_UX "White on Bitcoin orange is the brand"): both
 * labels are white, the chosen option sits on Bitcoin orange, and the others'
 * ground is 3:1 apart from it, so the choice shows by its fill. Returns what is
 * wrong, or null.
 */
export function brandToggleProblem(chosen: RenderedPair, other: RenderedPair): string | null {
  const white = (c: [number, number, number]) => c.every((v) => v >= 250);
  if (!white(chosen.fg)) { return `the chosen label is not white: ${chosen.fg.join(',')}`; }
  if (!white(other.fg)) { return `the other label is not white: ${other.fg.join(',')}`; }
  if (chosen.bg.some((v, i) => Math.abs(v - BITCOIN_ORANGE[i]) > 2)) { return `the chosen ground is not Bitcoin orange: ${chosen.bg.join(',')}`; }
  const apart = contrast(chosen.bg, other.bg);
  if (apart < 3) { return `the chosen ground is only ${apart.toFixed(2)}:1 apart from the other`; }
  return null;
}
