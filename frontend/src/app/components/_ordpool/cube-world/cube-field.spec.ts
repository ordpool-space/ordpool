import * as THREE from 'three';
import { CUBE_GAP, CubeField, Rgb } from './cube-field';
import { CubeTarget, MotionTiming } from './cube-motion';

/**
 * The field on real three.js objects; nothing here needs a WebGL context,
 * only the instance buffers the GPU would read.
 */
const timing: MotionTiming = { moveMs: 1000, fallMs: 500, leaveMs: 800, staggerMs: 0, dropHeight: 40 };

function drawn(field: CubeField): Map<string, { x: number; y: number; z: number; edge: number; color: number[] }> {
  const mesh = field.instances;
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const c = new THREE.Color();
  const out = new Map();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    m.decompose(p, q, s);
    mesh.getColorAt(i, c);
    out.set(field.idAt(i), { x: p.x, y: p.y, z: p.z, edge: s.x, color: [c.r, c.g, c.b] });
  }
  return out;
}

const red: Rgb = [1, 0, 0];
const blue: Rgb = [0, 0, 1];

describe('CubeField', () => {
  it('draws each cube on its slot, a street narrower, in its colour, once the fall is over', () => {
    const field = new CubeField(THREE, 4, timing);
    field.setLayout(new Map<string, CubeTarget>([['a', { x: 2, z: 3, size: 2 }], ['b', { x: 0, z: 0, size: 1 }]]), new Map([['a', red], ['b', blue]]), 0);
    expect(field.update(250)).toBe(true);
    expect(field.update(500)).toBe(false);
    const d = drawn(field);
    expect(d.get('a')).toEqual({ x: 2, y: 0, z: 3, edge: 2 - CUBE_GAP, color: [1, 0, 0] });
    expect(d.get('b')).toEqual({ x: 0, y: 0, z: 0, edge: 1 - CUBE_GAP, color: [0, 0, 1] });
  });

  it('draws a falling cube above its slot mid-fall', () => {
    const field = new CubeField(THREE, 4, timing);
    field.setLayout(new Map([['a', { x: 1, z: 1, size: 1 }]]), new Map([['a', red]]), 0);
    field.update(250);
    expect(drawn(field).get('a')!.y).toBeCloseTo(30, 9); // why: one cube was laid out above
  });

  it('removes a cube once it has lifted off, and keeps the others with their colours', () => {
    const field = new CubeField(THREE, 4, timing);
    field.setLayout(new Map([['a', { x: 0, z: 0, size: 1 }], ['b', { x: 1, z: 0, size: 1 }]]), new Map([['a', red], ['b', blue]]), 0);
    field.update(500);
    field.setLayout(new Map([['b', { x: 0, z: 0, size: 1 }]]), new Map([['b', blue]]), 1000);
    expect(field.count).toBe(2);
    expect(field.update(1400)).toBe(true);
    expect(field.update(2000)).toBe(false);
    expect(field.count).toBe(1);
    expect(drawn(field).get('b')).toEqual({ x: 0, y: 0, z: 0, edge: 1 - CUBE_GAP, color: [0, 0, 1] });
  });

  it('grows its buffer when the set outgrows it', () => {
    const field = new CubeField(THREE, 2, timing);
    const next = new Map<string, CubeTarget>();
    const colors = new Map<string, Rgb>();
    for (let i = 0; i < 5; i++) {
      next.set(`t${i}`, { x: i, z: 0, size: 1 });
      colors.set(`t${i}`, red);
    }
    field.setLayout(next, colors, 0);
    field.update(500);
    expect(field.count).toBe(5);
    expect([...drawn(field).values()].map((c) => c.x)).toEqual([0, 1, 2, 3, 4]);
  });

  it('reports the targets the cubes head for, without the leaving ones', () => {
    const field = new CubeField(THREE, 4, timing);
    field.setLayout(new Map([['a', { x: 0, z: 0, size: 1 }], ['b', { x: 1, z: 0, size: 1 }]]), new Map([['a', red], ['b', blue]]), 0);
    field.setLayout(new Map([['b', { x: 3, z: 3, size: 1 }]]), new Map([['b', blue]]), 100);
    expect([...field.targets().entries()]).toEqual([['b', { x: 3, z: 3, size: 1 }]]);
  });
});

describe('cube field images', () => {
  /** A layout from [id, x, z, size] rows. */
  const layout = (rows: Array<[string, number, number, number]>) => new Map<string, CubeTarget>(rows.map(([id, x, z, size]) => [id, { x, z, size }]));
  /** Each instance's image attribute (u, v, edge, on) by cube id. */
  const images = (field: CubeField) => {
    const attr = field.instances.geometry.getAttribute('aImg') as THREE.InstancedBufferAttribute;
    const out = new Map<string, number[]>();
    for (let i = 0; i < field.count; i++) out.set(field.idAt(i) as string, Array.from(attr.array.slice(i * 4, i * 4 + 4)));
    return out;
  };

  it('puts an image rect on the cubes that have one and none on the rest, and keeps it when the cubes are renumbered', () => {
    const field = new CubeField(THREE, 4, timing);
    field.setLayout(layout([['a', 0, 0, 2], ['b', 2, 0, 2]]), new Map([['a', red], ['b', blue]]), 0);
    field.setImages(new Map([['b', { u: 0.25, v: 0.5, size: 0.125 }]]));
    expect(images(field).get('a')).toEqual([0, 0, 0, 0]);
    expect(images(field).get('b')).toEqual([0.25, 0.5, 0.125, 1]);
    // 'a' leaves, 'c' comes: 'b' keeps its image wherever its instance lands.
    field.setLayout(layout([['c', 0, 0, 2], ['b', 2, 0, 2]]), new Map([['c', red]]), 0);
    field.update(10_000);
    expect(images(field).get('b')).toEqual([0.25, 0.5, 0.125, 1]);
    expect(images(field).get('c')).toEqual([0, 0, 0, 0]);
  });

  it('carries the image attribute over when the mesh grows', () => {
    const field = new CubeField(THREE, 1, timing);
    field.setImages(new Map([['z', { u: 0.5, v: 0.5, size: 0.25 }]]));
    field.setLayout(layout([['x', 0, 0, 1], ['y', 1, 0, 1], ['z', 2, 0, 1]]), new Map(), 0);
    expect(field.instances.geometry.getAttribute('aImg').count).toBeGreaterThanOrEqual(3);
    expect(images(field).get('z')).toEqual([0.5, 0.5, 0.25, 1]);
  });
});
