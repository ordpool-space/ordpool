import { FactRow, FlowSide } from './cube-face-content';

/**
 * Canvas 2D drawings for the faces of a transaction's cube. Every face but
 * the artifact one is drawn on a transparent canvas, so the cube's own
 * colour stays the face's colour and the drawing lies on it in white, with
 * the faint dark halo the timeline cube's labels carry.
 */

/** What the artifact face shows. */
export type ArtifactArt =
  | { kind: 'image'; image: CanvasImageSource; width: number; height: number; pixelated: boolean }
  | { kind: 'text'; title: string; text: string }
  | { kind: 'label'; title: string; subtitle?: string };

const WHITE = '#fff';
const HALO = 'rgba(0, 0, 0, 0.6)';

function canvas(size: number): { c: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) throw new Error('no 2D canvas context');
  return { c, g };
}

function halo(g: CanvasRenderingContext2D, size: number): void {
  g.shadowColor = HALO;
  g.shadowBlur = size / 128;
  g.shadowOffsetY = size / 256;
}

/** Shrinks `text` until it fits `width` at most at `px`, down to a third of it. */
function fit(g: CanvasRenderingContext2D, text: string, width: number, px: number, font: string, weight = ''): number {
  let size = px;
  for (; size > px / 3; size *= 0.92) {
    g.font = `${weight} ${Math.round(size)}px ${font}`;
    if (g.measureText(text).width <= width) break;
  }
  return size;
}

/** Top face: the fee rate, large, as on the timeline cube's top. */
export function paintFee(size: number, font: string, rate: string, unit: string): HTMLCanvasElement {
  const { c, g } = canvas(size);
  halo(g, size);
  g.fillStyle = WHITE;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  fit(g, rate, size * 0.86, size * 0.34, font, '600');
  g.fillText(rate, size / 2, size * 0.44);
  g.font = `${Math.round(size * 0.12)}px ${font}`;
  g.fillText(unit, size / 2, size * 0.7);
  return c;
}

/** Right face: label over value, one pair per row. */
export function paintFacts(size: number, font: string, rows: readonly FactRow[]): HTMLCanvasElement {
  const { c, g } = canvas(size);
  halo(g, size);
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.textBaseline = 'top';
  const pad = size * 0.08;
  const rowH = (size - 2 * pad) / Math.max(rows.length, 3);
  rows.forEach((row, i) => {
    const y = pad + i * rowH;
    g.globalAlpha = 0.75;
    g.font = `${Math.round(rowH * 0.28)}px ${font}`;
    g.fillText(row.label, pad, y);
    g.globalAlpha = 1;
    fit(g, row.value, size - 2 * pad, rowH * 0.46, font, '600');
    g.fillText(row.value, pad, y + rowH * 0.34);
  });
  return c;
}

/**
 * Back face: the money flow, inputs as bars on the left, outputs on the
 * right, each as tall as its share, joined by translucent ribbons in order;
 * null draws the schematic until the transaction is loaded.
 */
export function paintFlow(size: number, font: string, flow: { inputs: FlowSide; outputs: FlowSide } | null): HTMLCanvasElement {
  const { c, g } = canvas(size);
  const pad = size * 0.1;
  const barW = size * 0.1;
  const top = pad * 1.6;
  const h = size - top - pad;
  const left = pad;
  const right = size - pad - barW;
  g.fillStyle = WHITE;
  g.textBaseline = 'top';
  g.font = `${Math.round(size * 0.075)}px ${font}`;
  halo(g, size);
  g.textAlign = 'left';
  g.fillText(flow ? `${flow.inputs.count} in` : 'in', left, pad * 0.5);
  g.textAlign = 'right';
  g.fillText(flow ? `${flow.outputs.count} out` : 'out', size - pad, pad * 0.5);
  g.shadowColor = 'transparent';
  const ins = flow?.inputs.shares ?? [1];
  const outs = flow?.outputs.shares ?? [1];
  const gap = size * 0.012;
  const stack = (shares: readonly number[]) => {
    const usable = h - gap * (shares.length - 1);
    let y = top;
    return shares.map((s) => {
      const span = { y, h: Math.max(usable * s, 1) };
      y += span.h + gap;
      return span;
    });
  };
  const a = stack(ins);
  const b = stack(outs);
  // Ribbons: the value flows through in order, so the stretch where input i
  // and output j overlap on the shared 0..1 scale is one ribbon, as on the
  // transaction page's flow diagram.
  const at = (spans: Array<{ y: number; h: number }>, shares: readonly number[], f: number) => {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      if (f <= acc + shares[i] || i === shares.length - 1) {
        const within = shares[i] > 0 ? Math.min(1, Math.max(0, (f - acc) / shares[i])) : 0;
        return spans[i].y + within * spans[i].h;
      }
      acc += shares[i];
    }
    return top + h;
  };
  g.globalAlpha = flow ? 0.3 : 0.15;
  let ai = 0;
  let bi = 0;
  let accA = 0;
  let accB = 0;
  let from = 0;
  while (ai < ins.length && bi < outs.length) {
    const to = Math.min(accA + ins[ai], accB + outs[bi]);
    if (to > from) {
      const y0a = at(a, ins, from);
      const y1a = at(a, ins, to);
      const y0b = at(b, outs, from);
      const y1b = at(b, outs, to);
      const mid = size / 2;
      g.beginPath();
      g.moveTo(left + barW, y0a);
      g.bezierCurveTo(mid, y0a, mid, y0b, right, y0b);
      g.lineTo(right, y1b);
      g.bezierCurveTo(mid, y1b, mid, y1a, left + barW, y1a);
      g.closePath();
      g.fill();
    }
    from = to;
    if (to >= accA + ins[ai] - 1e-12) { accA += ins[ai]; ai++; }
    if (to >= accB + outs[bi] - 1e-12) { accB += outs[bi]; bi++; }
  }
  g.globalAlpha = flow ? 0.92 : 0.35;
  for (const s of a) g.fillRect(left, s.y, barW, s.h);
  for (const s of b) g.fillRect(right, s.y, barW, s.h);
  g.globalAlpha = 1;
  return c;
}

/**
 * Left back face: the QR code of the transaction's page, dark modules in a
 * deep shade of the cube's colour on a light square, so a phone reads it and
 * the face still carries the cube's hue.
 */
export function paintQr(size: number, modules: { size: number; get(row: number, col: number): boolean }, color: readonly [number, number, number]): HTMLCanvasElement {
  const { c, g } = canvas(size);
  const quiet = 2;
  const cell = Math.floor(size / (modules.size + 2 * quiet));
  const offset = Math.floor((size - cell * modules.size) / 2);
  g.fillStyle = 'rgba(255, 255, 255, 0.9)';
  const frame = offset - quiet * cell;
  g.fillRect(frame, frame, size - 2 * frame, size - 2 * frame);
  const dark = color.map((v) => Math.round(v * 255 * 0.35));
  g.fillStyle = `rgb(${dark[0]}, ${dark[1]}, ${dark[2]})`;
  for (let r = 0; r < modules.size; r++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(r, col)) g.fillRect(offset + col * cell, offset + r * cell, cell, cell);
    }
  }
  return c;
}

/**
 * Left face: the transaction's artifact on its own opaque ground, as the
 * timeline cube's screen: an image fitted whole, text in a monospace block,
 * or a title for what cannot be drawn here.
 */
export function paintArtifact(size: number, font: string, art: ArtifactArt): HTMLCanvasElement {
  const { c, g } = canvas(size);
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  if (art.kind === 'image') {
    const k = Math.min(size / art.width, size / art.height);
    const w = art.width * k;
    const h = art.height * k;
    g.imageSmoothingEnabled = !art.pixelated;
    g.drawImage(art.image, (size - w) / 2, (size - h) / 2, w, h);
    return c;
  }
  const pad = size * 0.08;
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.textBaseline = 'top';
  if (art.kind === 'label') {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    fit(g, art.title, size - 2 * pad, size * 0.16, font, '600');
    g.fillText(art.title, size / 2, art.subtitle ? size * 0.42 : size / 2);
    if (art.subtitle) {
      g.globalAlpha = 0.7;
      fit(g, art.subtitle, size - 2 * pad, size * 0.08, font);
      g.fillText(art.subtitle, size / 2, size * 0.62);
    }
    return c;
  }
  g.globalAlpha = 0.6;
  g.font = `${Math.round(size * 0.06)}px ${font}`;
  g.fillText(art.title, pad, pad);
  g.globalAlpha = 1;
  const px = Math.round(size * 0.065);
  g.font = `${px}px monospace`;
  const maxW = size - 2 * pad;
  let y = pad + size * 0.1;
  for (const line of wrap(g, art.text, maxW)) {
    if (y + px > size - pad) break;
    g.fillText(line, pad, y);
    y += px * 1.25;
  }
  return c;
}

/** Breaks `text` into lines no wider than `width`, by character (inscriptions are often unspaced). */
function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const ch of para) {
      if (g.measureText(line + ch).width > width && line) {
        lines.push(line);
        line = '';
      }
      line += ch;
    }
    lines.push(line);
    if (lines.length > 40) break;
  }
  return lines;
}
