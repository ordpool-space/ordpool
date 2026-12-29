import { OrdpoolTransactionFlags } from 'ordpool-parser';
import type { CubeBoxNow } from './cube-field';
import { CubeFaces, FaceHost, FaceReach } from './cube-faces';
import { AtlasRect, CubeImageAtlas, CubeImageKind } from './cube-image-atlas';
import { chooseFrames, CubeFrames } from './cube-frames';
import { Look } from './cube-quality';

type Three = typeof import('three');
type Css3d = typeof import('three/examples/jsm/renderers/CSS3DRenderer.js');

/**
 * How far the cubes' faces reach, by their size on screen: the walk and a
 * zoomed-in overview dress the cubes that fill the view, the whole-block
 * overview none.
 */
const FACE_REACH: FaceReach = { minShare: 0.08, max: 24, detailMax: 6, px: 128 };
/** Frames between two choices of the cubes that carry faces. */
const FACE_EVERY = 8;
/** The pointer rests this long (ms) on a cube before the cube is dressed: sweeping across the field loads nothing. */
const POINT_DWELL_MS = 200;

/** Which image route a transaction's image comes from, by its image flags (the 2D drawing's priority), or null. */
export function cubeImageKind(flags: bigint): CubeImageKind | null {
  if (flags & OrdpoolTransactionFlags.ordpool_inscription_image) return 'inscription';
  if (flags & OrdpoolTransactionFlags.ordpool_stamp_image) return 'stamp';
  if (flags & OrdpoolTransactionFlags.ordpool_atomical_image) return 'atomical';
  return null;
}

/** The cubes a dresser works on. Boxes are in the coordinates of `group`. */
export interface DressedWorld {
  /** Holds the cubes; the faces go into it. It is moved, never turned. */
  group: InstanceType<Three['Group']>;
  canvas: HTMLCanvasElement;
  camera: InstanceType<Three['PerspectiveCamera']>;
  /** Every cube's drawn box where it comes to rest: for a cube in motion, the place it is heading for. */
  restingBoxes(): ReadonlyMap<string, CubeBoxNow>;
  /** Cube `id`'s drawn box at `now`, or null. */
  boxOf(id: string, now: number): CubeBoxNow | null;
  /** Puts images on cubes: each id's rect in the atlas; a cube left out shows its colour. */
  setImages(rects: ReadonlyMap<string, AtlasRect>): void;
}

/**
 * Everything a cube shows beyond its colour, for any cube world: the image on
 * every image-bearing cube, near or far, and up close the six faces and the
 * minted cat (CubeFaces), and right in front of the reader, or under the
 * pointer, the inscription's live page (CubeFrames). Decides when the cubes to dress are chosen again.
 */
export class CubeDresser {
  readonly faces: CubeFaces;
  readonly atlas: CubeImageAtlas;
  readonly frames: CubeFrames;
  private pages = 0;
  private imageIds: string[] = [];
  private shownImages = 0;
  private sinceChoice = 0;
  /** The cubes to dress may have changed: the camera or the cubes moved, or other cubes came. */
  private stale = true;
  /** The cube under the pointer, since when (null: not yet seen by a frame), and whether it has been there long enough. */
  private pointed: { id: string; since: number | null; rested: boolean } | null = null;
  private readonly eye: InstanceType<Three['Vector3']>;
  private readonly dir: InstanceType<Three['Vector3']>;
  private readonly lastView: InstanceType<Three['Matrix4']>;

  constructor(THREE: Three, css: Css3d, private readonly world: DressedWorld, host: FaceHost) {
    this.eye = new THREE.Vector3();
    this.dir = new THREE.Vector3();
    this.lastView = new THREE.Matrix4();
    // A transaction that loaded may bring a live page: choose again even while the view is still.
    const changed = () => {
      this.stale = true;
      host.changed();
    };
    this.faces = new CubeFaces(THREE, { ...host, changed }, FACE_REACH);
    world.group.add(this.faces.group);
    this.frames = new CubeFrames(THREE, css, world.canvas, world.group, () => host.changed());
    this.atlas = new CubeImageAtlas(THREE);
    this.atlas.onChange = () => this.placeImages();
  }

  /** The quality ladder's look: how many cubes carry faces, and how finely drawn. */
  setLook(look: Look): void {
    this.faces.setReach({ ...FACE_REACH, max: look.faces, detailMax: look.details, px: look.facePx });
    this.pages = look.pages;
    this.stale = true;
  }

  /** The cube the reader points at, null for none: at rest on it, its faces and its live page show at any size worth a look. */
  point(id: string | null): void {
    if (id === (this.pointed?.id ?? null)) return;
    if (this.pointed?.rested) this.stale = true;
    this.pointed = id === null ? null : { id, since: null, rested: false };
  }

  /** The cubes that carry an image, by their flags; the first ones fill the atlas first. */
  setImageCubes(cubes: ReadonlyArray<{ id: string; flags: bigint }>): void {
    const wanted = new Map<string, CubeImageKind>();
    for (const { id, flags } of cubes) {
      const kind = cubeImageKind(flags);
      if (kind) wanted.set(id, kind);
    }
    this.imageIds = [...wanted.keys()];
    this.atlas.sync(wanted);
    this.placeImages();
    this.stale = true;
  }

  /** Images loaded, the atlas's edge, and the cubes that show or want one; for tests. */
  get images(): { loaded: number; edge: number; shown: number; wanted: number } {
    return { loaded: this.atlas.loadedCount, edge: this.atlas.edge, shown: this.shownImages, wanted: this.imageIds.length };
  }

  /**
   * The dressing's share of a frame: images that arrived go to the GPU, the
   * faces follow moving cubes and are chosen again (at most every FACE_EVERY
   * frames) when the view or the cubes changed, and the cats turn when
   * `turnCats`. Returns whether something new needs drawing, and whether
   * cats moved.
   */
  frame(now: number, dt: number, cubesMoving: boolean, turnCats: boolean): { redraw: boolean; catsTurned: boolean } {
    const redraw = this.atlas.flush(now);
    if (cubesMoving) {
      this.faces.follow((id) => this.world.boxOf(id, now));
      this.frames.follow((id) => this.world.boxOf(id, now));
      this.stale = true;
    }
    const { camera, group } = this.world;
    if (!camera.matrixWorld.equals(this.lastView)) {
      this.lastView.copy(camera.matrixWorld);
      this.stale = true;
    }
    if (this.pointed && !this.pointed.rested) {
      this.pointed.since ??= now;
      if (now - this.pointed.since >= POINT_DWELL_MS) {
        this.pointed.rested = true;
        this.stale = true;
      }
    }
    if (++this.sinceChoice >= FACE_EVERY && this.stale) {
      this.sinceChoice = 0;
      this.stale = false;
      this.eye.copy(camera.position).sub(group.position);
      camera.getWorldDirection(this.dir);
      const pointed = this.pointed?.rested ? this.pointed.id : null;
      this.faces.update(this.world.restingBoxes(), (id) => this.world.boxOf(id, now), { eye: this.eye, dir: this.dir, fov: camera.fov, aspect: camera.aspect }, pointed);
      // An image or a text is drawn on the face itself: from afar only a page needs its frame.
      const page = pointed !== null && this.faces.needsPage(pointed) ? pointed : null;
      this.frames.set(chooseFrames(this.faces.prominent, (id) => this.faces.pageOf(id), this.eye.z, this.frames.open, this.pages, page));
    }
    return { redraw, catsTurned: turnCats && this.faces.animate(dt) };
  }

  dispose(): void {
    this.frames.dispose();
    this.faces.dispose();
    this.atlas.dispose();
  }

  private placeImages(): void {
    const rects = new Map<string, AtlasRect>();
    for (const id of this.imageIds) {
      const r = this.atlas.rect(id);
      if (r) rects.set(id, r);
    }
    this.shownImages = rects.size;
    this.world.setImages(rects);
  }
}
