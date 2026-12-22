/**
 * Motion of a field of cubes whose layout changes: cubes that stay glide to
 * their new place, new ones fall in from above, the ones that go lift off and
 * shrink away.
 *
 * Pure functions of time, no three.js: the 3D view asks for every cube's pose
 * each frame and writes it into its instance matrices.
 */

/** A cube's floor position (its corner), how high its bottom floats, its edge, and a shrink factor. */
export interface CubePose {
  x: number;
  y: number;
  z: number;
  size: number;
  /** 1 at full size, 0 when gone. Shrinks around the cube's centre. */
  scale: number;
}

/** Where a cube is to stand. */
export interface CubeTarget {
  x: number;
  z: number;
  size: number;
}

export type TrackKind = 'enter' | 'move' | 'leave' | 'rest';

export interface CubeTrack {
  kind: TrackKind;
  from: CubePose;
  to: CubePose;
  /** When the motion starts (ms, same clock as `now`). Before it the cube holds `from`. */
  start: number;
  duration: number;
}

export interface MotionTiming {
  /** A staying cube's glide to its new place. */
  moveMs: number;
  /** A new cube's fall. */
  fallMs: number;
  /** A leaving cube's lift-off. */
  leaveMs: number;
  /** New cubes start their fall spread over this window, so they rain in rather than drop as one slab. */
  staggerMs: number;
  /** How far above the floor a new cube starts, and how far a leaving one rises. */
  dropHeight: number;
}

/**
 * Plans the move from the cubes on screen (`current`, their poses at `now`)
 * to the layout `next`.
 */
export function planMotion(
  current: ReadonlyMap<string, CubePose>,
  next: ReadonlyMap<string, CubeTarget>,
  now: number,
  timing: MotionTiming,
): Map<string, CubeTrack> {
  const tracks = new Map<string, CubeTrack>();
  for (const [id, target] of next) {
    const to: CubePose = { x: target.x, y: 0, z: target.z, size: target.size, scale: 1 };
    const from = current.get(id);
    if (!from) {
      tracks.set(id, {
        kind: 'enter',
        from: { ...to, y: timing.dropHeight },
        to,
        start: now + staggerOffset(id) * timing.staggerMs,
        duration: timing.fallMs,
      });
    } else if (samePose(from, to)) {
      tracks.set(id, { kind: 'rest', from: to, to, start: now, duration: 0 });
    } else {
      tracks.set(id, { kind: 'move', from: { ...from }, to, start: now, duration: timing.moveMs });
    }
  }
  for (const [id, from] of current) {
    if (!next.has(id)) {
      tracks.set(id, {
        kind: 'leave',
        from: { ...from },
        to: { ...from, y: from.y + timing.dropHeight, scale: 0 },
        start: now,
        duration: timing.leaveMs,
      });
    }
  }
  return tracks;
}

/** The pose of a cube on `track` at time `now`. */
export function poseAt(track: CubeTrack, now: number): CubePose {
  const t = progress(track, now);
  const { from, to } = track;
  switch (track.kind) {
    case 'rest':
      return to;
    case 'enter': {
      // Not yet dropped: out of sight, so the waiting cubes do not hang in the sky.
      if (now < track.start) {
        return { ...from, scale: 0 };
      }
      // Falling: speeds up the whole way down and stops on the floor.
      const e = t * t;
      return { ...to, y: from.y + (to.y - from.y) * e };
    }
    case 'leave': {
      // Lifting off: slow to start, then away.
      const e = t * t * t;
      return {
        x: from.x,
        z: from.z,
        size: from.size,
        y: from.y + (to.y - from.y) * e,
        scale: from.scale + (to.scale - from.scale) * e,
      };
    }
    case 'move': {
      const e = easeInOutCubic(t);
      return {
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
        z: from.z + (to.z - from.z) * e,
        size: from.size + (to.size - from.size) * e,
        scale: from.scale + (to.scale - from.scale) * e,
      };
    }
  }
}

/** Whether `track` has arrived at `now`. */
export function trackDone(track: CubeTrack, now: number): boolean {
  return progress(track, now) >= 1;
}

/** 0 before the start, 1 at and after the end. */
export function progress(track: CubeTrack, now: number): number {
  if (track.duration <= 0) {
    return now >= track.start ? 1 : 0;
  }
  return Math.min(1, Math.max(0, (now - track.start) / track.duration));
}

/**
 * A fixed spread in [0, 1) per id, so the order new cubes fall in looks
 * random but is the same on every run. A txid is random hex already; its
 * first eight digits are the spread. Other ids are hashed.
 */
export function staggerOffset(id: string): number {
  const head = id.slice(0, 8);
  if (/^[0-9a-f]{8}$/i.test(head)) {
    return parseInt(head, 16) / 0x1_0000_0000;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h / 0x1_0000_0000;
}

function samePose(a: CubePose, b: CubePose): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z && a.size === b.size && a.scale === b.scale;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
