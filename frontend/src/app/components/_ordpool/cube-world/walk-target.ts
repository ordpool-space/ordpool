/**
 * Which cube the walk's info panel is about: the one the walker faces, or
 * the one the reader tapped. Pure, no three.js and no DOM.
 */

/** A cube as the panel's choice sees it, in world units, standing on y = 0. */
export interface TargetBox {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

/** Where the walker stands (feet) and looks: `yaw` 0 towards -Z, as WalkController turns. */
export interface WalkerPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** The point the walker faces lies this far ahead: past the figure's own radius, at the face of the cube it stands at. */
const AHEAD = 0.9;
/** A cube counts as faced when it comes at least this near to that point; streets are 0.5 wide. */
const REACH = 1.2;
/** Another cube has to be this much nearer than the current one, so two cubes at nearly the same distance do not alternate. */
const MARGIN = 0.3;
/** Another cube has to stay the nearest for this long before the panel changes: walking past a cube does not open it. */
export const DWELL_MS = 300;
/** Nothing in reach for this long closes the panel; longer than the change, so a jump or a wide street does not blink it. */
export const LEAVE_MS = 900;
/** A tapped cube stays chosen until the walker is this much farther from it than at the nearest since the tap. */
const WALKED_AWAY = 2;

/** Distance from a point to the nearest point of a cube, 0 inside it. */
export function distanceToBox(x: number, y: number, z: number, b: TargetBox): number {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
  const dy = Math.max(0, y - b.height);
  return Math.hypot(dx, dy, dz);
}

/** The cube the walker faces, or null when none is in reach; `current` keeps its place against one hardly nearer. */
export function facedCube(boxes: Iterable<TargetBox>, walker: WalkerPose, current: string | null): string | null {
  const x = walker.x - Math.sin(walker.yaw) * AHEAD;
  const z = walker.z - Math.cos(walker.yaw) * AHEAD;
  let best: string | null = null;
  let bestDistance = REACH;
  let currentDistance = Infinity;
  for (const b of boxes) {
    const d = distanceToBox(x, walker.y, z, b);
    if (b.id === current) currentDistance = d;
    if (d < bestDistance) {
      best = b.id;
      bestDistance = d;
    }
  }
  return currentDistance <= REACH && currentDistance - bestDistance < MARGIN ? current : best;
}

/** Follows the walker and the taps, and says which cube the panel is about. */
export class WalkTarget {
  /** The cube the panel is about, or null. */
  id: string | null = null;
  /** The reader chose it with a tap. */
  tapped = false;
  private candidate: string | null = null;
  private since = 0;
  private nearest = Infinity;
  /** Where the chosen cube stood at the last look. */
  private stood: { x: number; z: number } | null = null;

  /** The reader tapped cube `id`, or (null) somewhere without one: the walker's own view decides again. */
  tap(id: string | null, now: number): void {
    this.tapped = id !== null;
    this.nearest = Infinity;
    this.stood = null;
    this.id = id;
    this.candidate = id;
    this.since = now;
  }

  /** The walk ended. */
  clear(): void {
    this.tap(null, 0);
  }

  /** One look at the field; returns whether the choice changed. */
  update(boxes: ReadonlyMap<string, TargetBox>, walker: WalkerPose, now: number): boolean {
    const before = this.id;
    const box = this.id === null ? undefined : boxes.get(this.id);
    if (this.id !== null && !box) {
      // The transaction left the block.
      this.clear();
      this.since = now;
    }
    if (this.tapped && box) {
      const d = distanceToBox(walker.x, walker.y, walker.z, box);
      // An update of the block moves its cubes; only the walker's own steps lead away from one.
      const moved = this.stood !== null && (this.stood.x !== box.minX || this.stood.z !== box.minZ);
      this.stood = { x: box.minX, z: box.minZ };
      this.nearest = moved ? d : Math.min(this.nearest, d);
      if (d <= this.nearest + WALKED_AWAY) return before !== this.id;
      this.tapped = false;
    }
    const faced = facedCube(boxes.values(), walker, this.id);
    if (faced !== this.candidate) {
      this.candidate = faced;
      this.since = now;
    }
    if (faced !== this.id && now - this.since >= (faced === null ? LEAVE_MS : DWELL_MS)) this.id = faced;
    return before !== this.id;
  }
}

/** A finger that moved less than this chose a cube; the sticks answer from 10 px on, so a touch that steers or looks never does. */
export const TAP_SLOP_PX = 8;
/** A finger that rested longer was holding, not tapping. */
export const TAP_MAX_MS = 350;

/** Tells taps from touches that steer, look or hold; each finger on its own, so a thumb on a stick does not stop a tap. */
export class TapWatch {
  private readonly down = new Map<number, { x: number; y: number; at: number }>();

  press(pointer: number, x: number, y: number, now: number): void {
    this.down.set(pointer, { x, y, at: now });
  }

  /** The finger moved; one that went too far is no tap any more, even if it comes back. */
  move(pointer: number, x: number, y: number): void {
    const from = this.down.get(pointer);
    if (from && Math.hypot(x - from.x, y - from.y) > TAP_SLOP_PX) this.down.delete(pointer);
  }

  /** The finger left the glass: whether that was a tap. */
  release(pointer: number, x: number, y: number, now: number): boolean {
    this.move(pointer, x, y);
    const from = this.down.get(pointer);
    this.down.delete(pointer);
    return !!from && now - from.at <= TAP_MAX_MS;
  }

  cancel(pointer: number): void {
    this.down.delete(pointer);
  }
}
