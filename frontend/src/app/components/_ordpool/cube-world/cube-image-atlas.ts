import * as quadtree from '@components/block-overview-graph/_ordpool/ordpool-quadtree-allocator';

type Three = typeof import('three');

/** The artifact routes that answer one renderable image for a transaction (same as the 2D drawing's atlas). */
export type CubeImageKind = 'inscription' | 'stamp' | 'atomical';

const PATHS: Record<CubeImageKind, string> = {
  inscription: '/content/',
  stamp: '/stamp-content/',
  atomical: '/atomical-content/',
};

/** Starting edge of the atlas in pixels; it doubles once when full. */
export const CUBE_ATLAS_SIZE = 1024;
export const CUBE_ATLAS_MAX = 2048;
/** Every image gets this many pixels: a cube face is seen far larger than a 2D square. */
const SLOT = 128;
/** Images loading at once. */
const PARALLEL = 6;
/** Fewest milliseconds between two uploads of the atlas to the GPU while images arrive. */
const UPLOAD_EVERY_MS = 250;
/** Remembered failures, oldest dropped first. */
const MAX_FAILED = 4096;

/** Where an image sits in the atlas, in texture coordinates: its lower left corner and its edge. */
export interface AtlasRect {
  u: number;
  v: number;
  size: number;
}

/** The atlas rect of a slot at (x, y, size) pixels in a canvas of `atlas` pixels, inside its 1 px gutter. Canvas y runs down, texture v up. */
export function slotRect(x: number, y: number, size: number, atlas: number): AtlasRect {
  return { u: (x + 1) / atlas, v: 1 - (y + size - 1) / atlas, size: (size - 2) / atlas };
}

interface Entry {
  txid: string;
  kind: CubeImageKind;
  node: quadtree.QuadNode;
  loaded: boolean;
  img: HTMLImageElement | null;
}

/**
 * The images of the image-bearing transactions (inscriptions, stamps,
 * atomicals) as one texture, for the cube field's shader to put on each
 * such cube's artifact face: one texture and one draw call for every cube,
 * near or far. Built as the 2D drawing's atlas is (quadtree slots, 1 px
 * gutters, same-origin content routes, a capped failure list), with the
 * uploads throttled and mipmaps, because cube faces are seen at every distance.
 */
export class CubeImageAtlas {
  readonly texture: InstanceType<Three['CanvasTexture']>;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private root: quadtree.QuadNode;
  private size = CUBE_ATLAS_SIZE;
  private readonly entries = new Map<string, Entry>();
  private readonly failed = new Set<string>();
  private queue: Entry[] = [];
  private running = 0;
  private dirty = false;
  private lastUpload = 0;
  private disposed = false;
  /** Called when images landed (the rects changed); the view puts them on its cubes and draws. */
  onChange: () => void = () => undefined;

  constructor(private readonly THREE: Three, private readonly load: (src: string) => Promise<HTMLImageElement> = loadImage) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = this.size;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D canvas context');
    this.ctx = ctx;
    this.root = quadtree.createRoot(this.size);
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.generateMipmaps = true;
  }

  /** The atlas's edge in pixels now. */
  get edge(): number {
    return this.size;
  }

  /**
   * Makes the atlas hold the images of `wanted` (txid to kind), the first ones
   * first: loads the new ones, frees the slots of the rest.
   */
  sync(wanted: ReadonlyMap<string, CubeImageKind>): void {
    for (const [txid, e] of this.entries) {
      if (!wanted.has(txid)) this.drop(txid, e);
    }
    for (const [txid, kind] of wanted) {
      if (this.entries.has(txid) || this.failed.has(txid)) continue;
      let node = quadtree.insert(this.root, SLOT);
      if (!node && this.size < CUBE_ATLAS_MAX) {
        this.grow();
        node = quadtree.insert(this.root, SLOT);
      }
      // Full: the remaining cubes keep their flat colour.
      if (!node) break;
      const e: Entry = { txid, kind, node, loaded: false, img: null };
      this.entries.set(txid, e);
      this.queue.push(e);
    }
    this.pump();
  }

  /** Where `txid`'s image is, once loaded; null before or without one. */
  rect(txid: string): AtlasRect | null {
    const e = this.entries.get(txid);
    return e?.loaded ? slotRect(e.node.x, e.node.y, e.node.size, this.size) : null;
  }

  /** How many images are loaded; for tests. */
  get loadedCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.loaded) n++;
    return n;
  }

  /** Uploads the atlas when images arrived and the last upload is long enough ago. Returns whether it uploaded. */
  flush(now: number): boolean {
    if (!this.dirty || now - this.lastUpload < UPLOAD_EVERY_MS) return false;
    this.dirty = false;
    this.lastUpload = now;
    this.texture.needsUpdate = true;
    return true;
  }

  /** Whether drawn images still wait for their upload. */
  get pending(): boolean {
    return this.dirty;
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
    this.entries.clear();
    this.texture.dispose();
  }

  private pump(): void {
    while (this.running < PARALLEL && this.queue.length) {
      const e = this.queue.shift() as Entry;
      if (this.entries.get(e.txid) !== e) continue;
      this.running++;
      this.load(`${PATHS[e.kind]}${e.txid}`).then(
        (img) => {
          if (this.disposed || this.entries.get(e.txid) !== e) return;
          e.img = img;
          this.draw(e);
          e.loaded = true;
          this.dirty = true;
          this.onChange();
        },
        () => {
          if (this.disposed || this.entries.get(e.txid) !== e) return;
          this.remember(e.txid);
          quadtree.remove(e.node);
          this.entries.delete(e.txid);
        },
      ).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  /** Draws `e`'s image into its slot, cover-fitted inside the gutter (the 2D atlas's crop). */
  private draw(e: Entry): void {
    const img = e.img;
    if (!img) return;
    const { x, y, size } = e.node;
    const inner = size - 2;
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    const k = Math.max(inner / w, inner / h);
    const sw = inner / k;
    const sh = inner / k;
    // Pixel art stays sharp when it is enlarged.
    this.ctx.imageSmoothingEnabled = k <= 1;
    this.ctx.clearRect(x, y, size, size);
    this.ctx.drawImage(img, (w - sw) / 2, (h - sh) / 2, sw, sh, x + 1, y + 1, inner, inner);
  }

  private drop(txid: string, e: Entry): void {
    quadtree.remove(e.node);
    this.ctx.clearRect(e.node.x, e.node.y, e.node.size, e.node.size);
    this.entries.delete(txid);
  }

  /** Doubles the atlas, keeping every slot where it is (the quadtree's old root becomes the top-left quarter). */
  private grow(): void {
    const next = this.size * 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = next;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(this.canvas, 0, 0);
    this.canvas = canvas;
    this.ctx = ctx;
    this.root = quadtree.expand(this.root);
    this.size = next;
    // A new size needs a new GPU texture.
    this.texture.image = canvas;
    this.texture.dispose();
    this.dirty = true;
  }

  private remember(txid: string): void {
    if (this.failed.size >= MAX_FAILED) {
      const oldest = this.failed.values().next().value;
      if (oldest !== undefined) this.failed.delete(oldest);
    }
    this.failed.add(txid);
  }
}

/** Loads an image same-origin, untainted, so the canvas can go to the GPU. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${src}`));
    img.src = src;
  });
}
