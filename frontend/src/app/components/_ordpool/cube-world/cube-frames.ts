import type { CubeBoxNow } from './cube-field';
import type { Candidate } from './cube-faces';

type Three = typeof import('three');
type Css3d = typeof import('three/examples/jsm/renderers/CSS3DRenderer.js');

/** A cube opens its frame when its edge spans this part of the view's height: close enough to read a page. */
const MIN_SHARE = 0.3;
/** An open frame stays until its cube spans less than this part of MIN_SHARE: a page does not reload at the edge. */
const KEEP = 0.7;
/** The cube the reader points at opens its frame from this part of the view's height on: smaller, a page is a few pixels. */
const POINTED_SHARE = 0.03;
/** Edge of a frame's page in CSS pixels, before it is scaled onto the cube. */
const PAGE_PX = 600;
/** The frame's edge as part of the cube's: a rim of the cube stays around it. */
const FILL = 0.94;

/**
 * Which cubes show their live page: the most prominent ones that have one,
 * are near enough, and are seen from the side it is on (+Z); an open one
 * keeps its place before a newcomer. The cube the reader points at
 * (`pointed`) comes before all of them, from much farther away.
 */
export function chooseFrames(
  ranked: readonly Candidate[],
  pageOf: (id: string) => string | null,
  eyeZ: number,
  open: ReadonlySet<string>,
  max: number,
  pointed: string | null = null,
): Array<{ id: string; box: CubeBoxNow; page: string }> {
  const out: Array<{ id: string; box: CubeBoxNow; page: string }> = [];
  const first = (id: string) => (id === pointed ? 2 : open.has(id) ? 1 : 0);
  for (const c of [...ranked].sort((a, b) => first(b.id) - first(a.id))) {
    if (out.length >= max) break;
    const from = c.id === pointed ? POINTED_SHARE : MIN_SHARE * (open.has(c.id) ? KEEP : 1);
    if (c.share < from || eyeZ <= c.box.z + c.box.edge) continue;
    const page = pageOf(c.id);
    if (page) out.push({ id: c.id, box: c.box, page });
  }
  return out;
}

interface Frame {
  object: InstanceType<Css3d['CSS3DObject']>;
  hole: InstanceType<Three['Mesh']>;
}

/**
 * Live inscription pages on the nearest cubes and the one pointed at: an iframe laid under the
 * canvas and moved with the cube by a CSS 3D transform, seen through a hole
 * the canvas leaves on the cube's artifact face. The hole is part of the 3D
 * scene, so whatever stands in front of the page covers it. Pages take no
 * pointer: the canvas above keeps the walk and the orbit.
 *
 * The same sandbox as every inscription preview: scripts, no same-origin.
 */
export class CubeFrames {
  private readonly renderer: InstanceType<Css3d['CSS3DRenderer']>;
  private readonly pages: InstanceType<Three['Scene']>;
  private readonly frames = new Map<string, Frame>();
  private readonly geometry: InstanceType<Three['PlaneGeometry']>;
  private readonly material: InstanceType<Three['MeshBasicMaterial']>;
  private width = 0;
  private height = 0;

  constructor(
    private readonly THREE: Three,
    private readonly css: Css3d,
    /** The WebGL canvas; the pages go under it. */
    canvas: HTMLCanvasElement,
    /** Holds the cubes; the holes go into it. */
    private readonly group: InstanceType<Three['Group']>,
    /** Pages opened, closed or loaded: the view needs drawing again. */
    private readonly changed: () => void,
  ) {
    this.renderer = new css.CSS3DRenderer();
    const layer = this.renderer.domElement;
    layer.className = 'cube-pages';
    layer.style.position = 'absolute';
    layer.style.left = layer.style.top = '0';
    layer.style.pointerEvents = 'none';
    // Pictures on cubes, as the canvas is: nothing to focus or read out here.
    layer.setAttribute('aria-hidden', 'true');
    // Under the canvas whatever the canvas's own position, but over the host's background.
    layer.style.zIndex = '-1';
    if (canvas.parentElement) {
      canvas.parentElement.style.isolation = 'isolate';
      canvas.parentElement.insertBefore(layer, canvas);
    }
    this.pages = new THREE.Scene();
    this.geometry = new THREE.PlaneGeometry(1, 1);
    // Writes "nothing" with its depth: the canvas is see-through there.
    // `transparent` keeps the alpha, NoBlending puts it over what is behind.
    this.material = new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0, transparent: true, blending: THREE.NoBlending });
  }

  /** The cubes whose page is open, and whether each has loaded; for tests. */
  get state(): Array<{ id: string; loaded: boolean }> {
    return [...this.frames].map(([id, f]) => ({ id, loaded: f.hole.visible }));
  }

  get open(): ReadonlySet<string> {
    return new Set(this.frames.keys());
  }

  /** Shows exactly these pages. */
  set(wanted: ReadonlyArray<{ id: string; box: CubeBoxNow; page: string }>): void {
    const keep = new Set(wanted.map((w) => w.id));
    let changed = false;
    for (const [id, f] of this.frames) {
      if (keep.has(id)) continue;
      this.close(id, f);
      changed = true;
    }
    for (const { id, box, page } of wanted) {
      if (!this.frames.has(id)) {
        this.frames.set(id, this.openPage(page));
        changed = true;
      }
      this.place(id, box);
    }
    // The page enters the document with the next drawn frame, and only then loads.
    if (changed) this.changed();
  }

  /** Moves the open pages with their cubes. */
  follow(boxOf: (id: string) => CubeBoxNow | null): void {
    for (const id of this.frames.keys()) {
      const box = boxOf(id);
      if (box) this.place(id, box);
    }
  }

  /** Lays the pages where `camera` sees their cubes; once per drawn frame, after the canvas. */
  render(camera: InstanceType<Three['PerspectiveCamera']>, width: number, height: number): void {
    if (!this.frames.size) return;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height);
    }
    this.renderer.render(this.pages, camera);
  }

  dispose(): void {
    for (const [id, f] of this.frames) this.close(id, f);
    this.renderer.domElement.remove();
    this.geometry.dispose();
    this.material.dispose();
  }

  private openPage(page: string): Frame {
    const el = document.createElement('iframe');
    // SECURITY LOCK: never allow-same-origin (safe-url.pipe.ts).
    el.setAttribute('sandbox', 'allow-scripts');
    el.setAttribute('scrolling', 'no');
    el.tabIndex = -1;
    el.style.width = el.style.height = `${PAGE_PX}px`;
    el.style.border = '0';
    const hole = new this.THREE.Mesh(this.geometry, this.material);
    // After the faces, whose label stands in until the page has loaded.
    hole.renderOrder = 2;
    hole.visible = false;
    el.addEventListener('load', () => {
      hole.visible = true;
      this.changed();
    });
    el.src = page;
    const object = new this.css.CSS3DObject(el);
    // The three.js class lets its elements take the pointer.
    el.style.pointerEvents = 'none';
    this.pages.add(object);
    this.group.add(hole);
    return { object, hole };
  }

  private place(id: string, box: CubeBoxNow): void {
    const f = this.frames.get(id);
    if (!f) return;
    const h = box.edge / 2;
    // In front of the face shell, which stands 0.4 % outside the cube.
    f.hole.position.set(box.x + h, box.y + h, box.z + box.edge * 1.01 + 0.004);
    f.hole.scale.setScalar(Math.max(box.edge * FILL, 1e-4));
    f.object.position.copy(f.hole.position).add(this.group.position);
    f.object.scale.setScalar(Math.max(box.edge * FILL, 1e-4) / PAGE_PX);
  }

  private close(id: string, f: Frame): void {
    this.pages.remove(f.object);
    f.hole.removeFromParent();
    this.frames.delete(id);
  }
}
