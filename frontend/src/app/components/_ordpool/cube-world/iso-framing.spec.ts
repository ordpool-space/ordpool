import { centredBox, cross, dot, extentNdc, fitDistance, FrameBox, ISO_DIR, normalize, TOP_DIR, TOP_UP, Vec3, WORLD_UP } from './iso-framing';

/** Projects `p` for a camera at `eye` looking at `target`: the largest of |x| and |y| in normalised device coordinates. */
function ndc(p: Vec3, eye: Vec3, target: Vec3, up: Vec3, fovDeg: number, aspect: number): { x: number; y: number } {
  const f = normalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const r = normalize(cross(f, up));
  const u = cross(r, f);
  const v: Vec3 = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const depth = dot(v, f);
  const tanV = Math.tan((Math.PI * fovDeg) / 360);
  return { x: dot(v, r) / depth / (tanV * aspect), y: dot(v, u) / depth / tanV };
}

function extentFrom(box: FrameBox, dir: Vec3, up: Vec3, fov: number, aspect: number): { x: number; y: number } {
  const target: Vec3 = [0, (box.minY + box.maxY) / 2, 0];
  const d = fitDistance(box, target, dir, up, fov, aspect);
  const eye: Vec3 = [target[0] + dir[0] * d, target[1] + dir[1] * d, target[2] + dir[2] * d];
  let x = 0;
  let y = 0;
  for (const cx of [box.minX, box.maxX]) for (const cy of [box.minY, box.maxY]) for (const cz of [box.minZ, box.maxZ]) {
    const n = ndc([cx, cy, cz], eye, target, up, fov, aspect);
    x = Math.max(x, Math.abs(n.x));
    y = Math.max(y, Math.abs(n.y));
  }
  return { x, y };
}

describe('fitDistance', () => {
  const box = centredBox(88, 88, 12);

  it.each([
    ['square', 1],
    ['portrait phone', 390 / 844],
    ['landscape', 1440 / 900],
  ])('frames the whole box corner-on on a %s screen, touching the edge with one corner', (_name, aspect) => {
    const e = extentFrom(box, ISO_DIR, WORLD_UP, 15, aspect);
    expect(Math.max(e.x, e.y)).toBeCloseTo(1, 6);
    expect(e.x).toBeLessThanOrEqual(1 + 1e-9);
    expect(e.y).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('frames the flat field from straight above edge to edge on a square screen', () => {
    const flat = centredBox(80, 80, 0);
    const e = extentFrom(flat, TOP_DIR, TOP_UP, 15, 1);
    expect(e.x).toBeCloseTo(1, 6);
    expect(e.y).toBeCloseTo(1, 6);
  });

  it('needs more distance corner-on than from above, since the diamond is wider than the square', () => {
    const flat = centredBox(80, 80, 0);
    expect(fitDistance(flat, [0, 0, 0], ISO_DIR, WORLD_UP, 15, 1)).toBeGreaterThan(fitDistance(flat, [0, 0, 0], TOP_DIR, TOP_UP, 15, 1));
  });
});

describe('extentNdc', () => {
  // x sees width and height, y sees depth: each side of the box decides one of the results.
  const project = ([x, y, z]: Vec3) => ({ x: x * 100 + y, y: z });

  it('takes the farthest corner on either side', () => {
    expect(extentNdc({ minX: -1, maxX: 4, minY: 0, maxY: 20, minZ: -7, maxZ: 3 }, project)).toEqual({ x: 420, y: 7 });
    expect(extentNdc({ minX: -9, maxX: 4, minY: 0, maxY: 20, minZ: -7, maxZ: 8 }, project)).toEqual({ x: 900, y: 8 });
  });
});
