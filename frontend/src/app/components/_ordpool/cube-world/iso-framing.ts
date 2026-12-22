/**
 * Camera framing for a box of cubes standing on the floor (y = 0 upwards).
 *
 * Pure vector math on plain tuples, so it runs without three.js and without
 * WebGL; the 3D views turn the result into a camera position.
 */
export type Vec3 = readonly [number, number, number];

/** An axis-aligned box in world units. */
export interface FrameBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** Corner-on view: the camera looks down the (1, 1, 1) diagonal, one vertex towards the viewer. */
export const ISO_DIR: Vec3 = normalize([1, 1, 1]);
/** Straight down; screen-up is world -Z, the orientation of the 2D drawings. */
export const TOP_DIR: Vec3 = [0, 1, 0];
export const WORLD_UP: Vec3 = [0, 1, 0];
export const TOP_UP: Vec3 = [0, 0, -1];

/**
 * Distance from `target`, along `dir` (unit, pointing at the camera), at
 * which every corner of `box` is inside a perspective view with vertical
 * field of view `fovDeg` and the given aspect: each corner needs
 * |offset| / tan(half-FOV) of depth in front of it, plus its own offset
 * towards the camera.
 *
 * Seen corner-on, a W x D floor is a diamond as wide as its diagonal, so the
 * iso pose needs more distance than the top-down one, and on a tall portrait
 * screen far more.
 */
export function fitDistance(box: FrameBox, target: Vec3, dir: Vec3, up: Vec3, fovDeg: number, aspect: number): number {
  const tanV = Math.tan((Math.PI * fovDeg) / 360);
  const tanH = tanV * aspect;
  const basisX = normalize(cross(up, dir));
  const basisY = cross(dir, basisX);
  let dist = 0;
  for (const x of [box.minX, box.maxX]) {
    for (const y of [box.minY, box.maxY]) {
      for (const z of [box.minZ, box.maxZ]) {
        const c: Vec3 = [x - target[0], y - target[1], z - target[2]];
        const depth = dot(c, dir);
        dist = Math.max(
          dist,
          Math.abs(dot(c, basisX)) / tanH + depth,
          Math.abs(dot(c, basisY)) / tanV + depth,
        );
      }
    }
  }
  return dist;
}

/** A floor of `width` x `depth` centred on the origin, holding cubes up to `height`. */
export function centredBox(width: number, depth: number, height: number): FrameBox {
  return { minX: -width / 2, maxX: width / 2, minY: 0, maxY: height, minZ: -depth / 2, maxZ: depth / 2 };
}

/**
 * How far `box` reaches on screen: the largest |x| and |y| of its eight
 * corners in normalised device coordinates, as `project` maps them for the
 * current camera. Within 1 means fully in view.
 */
export function extentNdc(box: FrameBox, project: (corner: Vec3) => { x: number; y: number }): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const cx of [box.minX, box.maxX]) {
    for (const cy of [box.minY, box.maxY]) {
      for (const cz of [box.minZ, box.maxZ]) {
        const n = project([cx, cy, cz]);
        x = Math.max(x, Math.abs(n.x));
        y = Math.max(y, Math.abs(n.y));
      }
    }
  }
  return { x, y };
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}
