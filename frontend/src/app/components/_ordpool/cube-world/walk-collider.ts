type Three = typeof import('three');
type Vector3 = InstanceType<Three['Vector3']>;
type Ray = InstanceType<Three['Ray']>;
type OctreeCtor = typeof import('three/examples/jsm/math/Octree.js')['Octree'];

/** The walker's body: a vertical capsule from `start` (feet) to `end` (eyes). */
export interface WalkCapsule {
  start: Vector3;
  end: Vector3;
  radius: number;
}

/** Push-out for the capsule: move it `depth` along `normal` to clear the contact. */
export interface WalkHit {
  normal: Vector3;
  depth: number;
}

/**
 * What the walk collides with: the cubes. The floor is the plane y = 0 and
 * handled by the walk itself.
 */
export interface WalkCollider {
  /** The deepest contact of the capsule with a cube, or false. */
  capsuleIntersect(capsule: WalkCapsule): WalkHit | false;
  /** Distance along `ray` to the nearest cube face it meets from outside, Infinity when none. */
  rayDistance(ray: Ray): number;
  /** Build what the collisions need; called when the walk is asked for, so the cost lands on the click. */
  prepare(): void;
}

/** A cube as the walk sees it: its footprint and height, in world units, standing on y = 0. */
export interface CubeBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

/**
 * Collision against a set of axis-aligned cubes on the floor, through a hash
 * of unit cells. Cheap to rebuild, so a field whose layout changes can hand
 * over its new cubes on every change.
 *
 * Takes the walk's capsule as vertical (feet and eyes share x and z), which
 * the walk keeps it. Rays are cast straight up or down by the walk; others
 * are tested against every cube.
 */
export class BoxGridCollider implements WalkCollider {
  private boxes: CubeBox[] = [];
  private cells = new Map<string, number[]>();

  constructor(private readonly THREE: Three) {}

  /** Replaces the cubes. */
  setBoxes(boxes: readonly CubeBox[]): void {
    this.boxes = [...boxes];
    this.cells.clear();
    this.boxes.forEach((b, i) => {
      for (let cx = Math.floor(b.minX); cx < Math.ceil(b.maxX); cx++) {
        for (let cz = Math.floor(b.minZ); cz < Math.ceil(b.maxZ); cz++) {
          const key = cellKey(cx, cz);
          const list = this.cells.get(key);
          if (list) list.push(i); else this.cells.set(key, [i]);
        }
      }
    });
  }

  prepare(): void {
    // Built in setBoxes().
  }

  capsuleIntersect(c: WalkCapsule): WalkHit | false {
    const x = c.start.x;
    const z = c.start.z;
    const y0 = Math.min(c.start.y, c.end.y);
    const y1 = Math.max(c.start.y, c.end.y);
    const r = c.radius;
    let best: { nx: number; ny: number; nz: number; depth: number } | null = null;
    for (const b of this.near(x - r, x + r, z - r, z + r)) {
      const qx = clamp(x, b.minX, b.maxX);
      const qz = clamp(z, b.minZ, b.maxZ);
      const dx = x - qx;
      const dz = z - qz;
      // The segment point nearest the cube's height range.
      const dy = y0 > b.height ? y0 - b.height : y1 < 0 ? y1 : 0;
      const dist = Math.hypot(dx, dy, dz);
      if (dist >= r) continue;
      let hit: { nx: number; ny: number; nz: number; depth: number };
      if (dist > 1e-9) {
        hit = { nx: dx / dist, ny: dy / dist, nz: dz / dist, depth: r - dist };
      } else {
        // The axis is inside the cube: out over the nearest face, the top
        // counting from the feet.
        const options = [
          { nx: 0, ny: 1, nz: 0, depth: b.height - (y0 - r) },
          { nx: -1, ny: 0, nz: 0, depth: x - b.minX + r },
          { nx: 1, ny: 0, nz: 0, depth: b.maxX - x + r },
          { nx: 0, ny: 0, nz: -1, depth: z - b.minZ + r },
          { nx: 0, ny: 0, nz: 1, depth: b.maxZ - z + r },
        ];
        hit = options.reduce((m, o) => (o.depth < m.depth ? o : m));
      }
      if (!best || hit.depth > best.depth) best = hit;
    }
    if (!best) return false;
    return { normal: new this.THREE.Vector3(best.nx, best.ny, best.nz), depth: best.depth };
  }

  rayDistance(ray: Ray): number {
    const o = ray.origin;
    const d = ray.direction;
    const vertical = Math.abs(d.x) < 1e-9 && Math.abs(d.z) < 1e-9;
    let best = Infinity;
    const candidates = vertical ? this.near(o.x, o.x, o.z, o.z) : this.boxes;
    for (const b of candidates) {
      const t = slabEntry(o.x, o.y, o.z, d.x, d.y, d.z, b);
      if (t < best) best = t;
    }
    return best;
  }

  private *near(minX: number, maxX: number, minZ: number, maxZ: number): Iterable<CubeBox> {
    const seen = new Set<number>();
    for (let cx = Math.floor(minX); cx <= Math.floor(maxX); cx++) {
      for (let cz = Math.floor(minZ); cz <= Math.floor(maxZ); cz++) {
        for (const i of this.cells.get(cellKey(cx, cz)) ?? []) {
          if (!seen.has(i)) {
            seen.add(i);
            yield this.boxes[i];
          }
        }
      }
    }
  }
}

/**
 * Collision against a fixed scene through three's Octree, built from a
 * throwaway group of cube meshes (Octree does not walk an InstancedMesh's
 * instances).
 */
export class OctreeCollider implements WalkCollider {
  private octree: InstanceType<OctreeCtor> | null = null;

  /** `build` returns the finished octree; it runs once, on the first prepare() or contact query. */
  constructor(private readonly build: () => InstanceType<OctreeCtor>) {}

  get built(): boolean {
    return this.octree !== null;
  }

  prepare(): void {
    this.octree ??= this.build();
  }

  capsuleIntersect(c: WalkCapsule): WalkHit | false {
    this.prepare();
    // The capsule type three expects; the walk hands its own Capsule in.
    return (this.octree as InstanceType<OctreeCtor>).capsuleIntersect(c as never) || false;
  }

  rayDistance(ray: Ray): number {
    this.prepare();
    // Octree.rayIntersect returns { distance, ... } or false; its typings
    // in three's examples omit it.
    const hit = (this.octree as unknown as { rayIntersect(r: Ray): { distance: number } | false }).rayIntersect(ray);
    return hit ? hit.distance : Infinity;
  }
}

function cellKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Distance at which a ray from outside enters the box, Infinity when it
 * misses or starts inside (a face met from inside is a back face, which the
 * walk's probes do not count, matching the octree's culled ray test).
 */
function slabEntry(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, b: CubeBox): number {
  let tmin = -Infinity;
  let tmax = Infinity;
  const axes: Array<[number, number, number, number]> = [[ox, dx, b.minX, b.maxX], [oy, dy, 0, b.height], [oz, dz, b.minZ, b.maxZ]];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return Infinity;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  }
  if (tmax < tmin || tmin < 0) return Infinity;
  return tmin;
}
