import { CubePose, CubeTarget, MotionTiming, planMotion, poseAt, progress, staggerOffset, trackDone } from './cube-motion';

const timing: MotionTiming = { moveMs: 1000, fallMs: 500, leaveMs: 800, staggerMs: 400, dropHeight: 50 };
const at = (x: number, z: number, size = 1): CubeTarget => ({ x, z, size });
const resting = (x: number, z: number, size = 1): CubePose => ({ x, y: 0, z, size, scale: 1 });

describe('planMotion', () => {
  const current = new Map<string, CubePose>([['stay', resting(0, 0)], ['slide', resting(1, 0)], ['gone', resting(2, 0)]]);
  const next = new Map<string, CubeTarget>([['stay', at(0, 0)], ['slide', at(5, 3, 2)], ['new', at(7, 7)]]);
  const tracks = planMotion(current, next, 1000, timing);

  it('keeps a cube that does not move at rest', () => {
    expect(tracks.get('stay')?.kind).toBe('rest');
  });

  it('glides a staying cube from where it is to its new slot', () => {
    const t = tracks.get('slide');
    expect(t?.kind).toBe('move');
    expect(poseAt(t!, 1000)).toEqual(resting(1, 0)); // why: the line above asserted the track exists
    expect(poseAt(t!, 1500)).toEqual({ x: 3, y: 0, z: 1.5, size: 1.5, scale: 1 });
    expect(poseAt(t!, 2000)).toEqual(resting(5, 3, 2));
  });

  it('drops a new cube from the drop height onto its slot, after its stagger', () => {
    const t = tracks.get('new');
    expect(t?.kind).toBe('enter');
    const start = 1000 + staggerOffset('new') * timing.staggerMs;
    expect(t!.start).toBeCloseTo(start, 9); // why: asserted above
    // Hidden while it waits, so waiting cubes do not hang in the sky.
    expect(poseAt(t!, start - 1).scale).toBe(0);
    expect(poseAt(t!, start)).toEqual({ x: 7, y: 50, z: 7, size: 1, scale: 1 });
    // Falling speeds up: a quarter of the way down at half the time.
    expect(poseAt(t!, start + 250).y).toBeCloseTo(37.5, 9);
    expect(poseAt(t!, start + 500)).toEqual(resting(7, 7));
  });

  it('lifts a cube that left the layout and shrinks it away', () => {
    const t = tracks.get('gone');
    expect(t?.kind).toBe('leave');
    expect(poseAt(t!, 1800)).toEqual({ x: 2, y: 50, z: 0, size: 1, scale: 0 });
    expect(trackDone(t!, 1799)).toBe(false);
    expect(trackDone(t!, 1800)).toBe(true);
  });

  it('plans exactly the cubes of both sets', () => {
    expect([...tracks.keys()].sort()).toEqual(['gone', 'new', 'slide', 'stay']);
  });

  it('starts a move from a cube caught in mid-air, not from its slot', () => {
    const midAir = new Map<string, CubePose>([['a', { x: 4, y: 20, z: 4, size: 1, scale: 1 }]]);
    const t = planMotion(midAir, new Map([['a', at(4, 4)]]), 0, timing).get('a');
    expect(t?.kind).toBe('move');
    expect(t!.from.y).toBe(20); // why: asserted above
  });
});

describe('progress', () => {
  it('runs from 0 to 1 over the duration and holds there', () => {
    const t = { kind: 'move' as const, from: resting(0, 0), to: resting(1, 0), start: 100, duration: 200 };
    expect([50, 100, 200, 300, 400].map((n) => progress(t, n))).toEqual([0, 0, 0.5, 1, 1]);
  });
});

describe('staggerOffset', () => {
  it('reads a txid\'s first eight hex digits as a fraction', () => {
    expect(staggerOffset('80000000' + 'f'.repeat(56))).toBe(0.5);
    expect(staggerOffset('00000000' + 'f'.repeat(56))).toBe(0);
  });

  it('spreads other ids over [0, 1) and gives the same id the same offset', () => {
    const offsets = ['a', 'b', 'stay', 'new'].map(staggerOffset);
    for (const o of offsets) {
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThan(1);
    }
    expect(new Set(offsets).size).toBe(4);
    expect(staggerOffset('new')).toBe(offsets[3]);
  });
});
