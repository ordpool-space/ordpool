import { DWELL_MS, facedCube, LEAVE_MS, TapWatch, TargetBox, TAP_MAX_MS, TAP_SLOP_PX, WalkTarget } from './walk-target';

const cube = (id: string, x: number, z: number, edge = 0.5): TargetBox => ({ id, minX: x, maxX: x + edge, minZ: z, maxZ: z + edge, height: edge });
const field = (...boxes: TargetBox[]) => new Map(boxes.map((b) => [b.id, b]));
/** Looking towards -Z from the origin, unless told otherwise. */
const at = (x = 0, z = 0, yaw = 0, y = 0) => ({ x, y, z, yaw });
/** One look every 100 ms from `from` to `to`, as the view does. */
const run = (t: WalkTarget, boxes: ReadonlyMap<string, TargetBox>, w: ReturnType<typeof at>, from: number, to: number) => {
  for (let now = from; now <= to; now += 100) t.update(boxes, w, now);
};

describe('the cube the walker faces', () => {
  const ahead = cube('ahead', -0.25, -1.4);
  const behind = cube('behind', -0.25, 0.9);
  const right = cube('right', 0.9, -0.25);

  it('is the one in the direction of the view, whichever way the walker turned', () => {
    const boxes = [ahead, behind, right];
    expect(facedCube(boxes, at(), null)).toBe('ahead');
    expect(facedCube(boxes, at(0, 0, Math.PI), null)).toBe('behind');
    expect(facedCube(boxes, at(0, 0, -Math.PI / 2), null)).toBe('right');
  });

  it('is none when every cube is out of reach, also for a walker high above them', () => {
    expect(facedCube([cube('far', -0.25, -6)], at(), null)).toBe(null);
    expect(facedCube([ahead], at(0, 0, 0, 5), null)).toBe(null);
  });

  it('stays the current one against a cube hardly nearer, and gives way to one clearly nearer', () => {
    const near = cube('near', -0.25, -1.2);
    const beside = cube('beside', 0.4, -1.2);
    expect(facedCube([near, beside], at(), 'beside')).toBe('near');
    expect(facedCube([cube('a', 0.05, -1.2), cube('b', -0.75, -1.2)], at(), 'b')).toBe('b');
    expect(facedCube([cube('a', 0.05, -1.2), cube('b', -0.75, -1.2)], at(), null)).toBe('a');
  });
});

describe('WalkTarget', () => {
  const a = cube('a', -0.25, -1.4);
  const b = cube('b', 5, -1.4);
  const boxes = field(a, b);

  it('takes a cube only after the walker stayed at it', () => {
    const t = new WalkTarget();
    run(t, boxes, at(), 1000, 1000 + DWELL_MS - 100);
    expect(t.id).toBe(null);
    t.update(boxes, at(), 1000 + DWELL_MS);
    expect(t.id).toBe('a');
  });

  it('does not change for a cube passed on the way, and lets go only after a while without one', () => {
    const t = new WalkTarget();
    run(t, boxes, at(), 0, 500);
    run(t, boxes, at(5.25), 600, 700);
    expect(t.id).toBe('a');
    run(t, boxes, at(20), 800, 800 + LEAVE_MS - 100);
    expect(t.id).toBe('a');
    t.update(boxes, at(20), 800 + LEAVE_MS);
    expect(t.id).toBe(null);
  });

  it('keeps a tapped cube on the way to it, and lets go when the walker has left it behind', () => {
    const t = new WalkTarget();
    t.tap('b', 0);
    run(t, boxes, at(), 0, 2000);
    expect([t.id, t.tapped]).toEqual(['b', true]);
    run(t, boxes, at(5.25), 2100, 3000);
    expect([t.id, t.tapped]).toEqual(['b', true]);
    run(t, boxes, at(0), 3100, 4000);
    expect([t.id, t.tapped]).toEqual(['a', false]);
  });

  it('keeps a tapped cube that an update of the block moves away, and still lets go when the walker leaves it behind', () => {
    const t = new WalkTarget();
    t.tap('b', 0);
    run(t, boxes, at(), 0, 500);
    const moved = field(a, cube('b', 30, -1.4));
    run(t, moved, at(), 600, 3000);
    expect([t.id, t.tapped]).toEqual(['b', true]);
    run(t, moved, at(-3), 3100, 5000);
    expect([t.id, t.tapped]).toEqual([null, false]);
  });

  it('lets go at once of a cube that left the block, tapped or not', () => {
    const t = new WalkTarget();
    t.tap('b', 0);
    expect(t.update(field(a), at(20), 100)).toBe(true);
    expect([t.id, t.tapped]).toEqual([null, false]);
  });

  it('a tap beside the cubes gives the choice back to the walker', () => {
    const t = new WalkTarget();
    t.tap('b', 0);
    t.tap(null, 100);
    expect(t.id).toBe(null);
    run(t, boxes, at(), 200, 200 + DWELL_MS);
    expect(t.id).toBe('a');
  });
});

describe('TapWatch', () => {
  it('a short, still touch is a tap', () => {
    const w = new TapWatch();
    w.press(1, 10, 10, 0);
    expect(w.release(1, 10 + TAP_SLOP_PX, 10, TAP_MAX_MS)).toBe(true);
  });

  it('a touch that moved is none, even when it came back, and neither is a long one', () => {
    const w = new TapWatch();
    w.press(1, 10, 10, 0);
    w.move(1, 10 + TAP_SLOP_PX + 1, 10);
    expect(w.release(1, 10, 10, 50)).toBe(false);
    w.press(1, 10, 10, 0);
    expect(w.release(1, 10, 10, TAP_MAX_MS + 1)).toBe(false);
    w.press(1, 10, 10, 0);
    w.cancel(1);
    expect(w.release(1, 10, 10, 50)).toBe(false);
  });

  it('tells a tap beside a thumb that steers', () => {
    const w = new TapWatch();
    w.press(1, 10, 10, 0);
    w.press(2, 200, 10, 10);
    w.move(1, 60, 10);
    expect(w.release(2, 200, 10, 90)).toBe(true);
    expect(w.release(1, 60, 10, 100)).toBe(false);
  });
});
