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
