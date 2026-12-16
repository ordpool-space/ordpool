import * as THREE from 'three';
import { BoxGridCollider, CubeBox } from './walk-collider';

const box = (minX: number, minZ: number, edge: number): CubeBox => ({ minX, maxX: minX + edge, minZ, maxZ: minZ + edge, height: edge });
const capsule = (x: number, footY: number, z: number, r = 0.22) => ({
  start: new THREE.Vector3(x, footY + r, z),
  end: new THREE.Vector3(x, footY + 0.58, z),
  radius: r,
});
const down = (x: number, y: number, z: number) => new THREE.Ray(new THREE.Vector3(x, y, z), new THREE.Vector3(0, -1, 0));
const up = (x: number, y: number, z: number) => new THREE.Ray(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 1, 0));

describe('BoxGridCollider', () => {
  const collider = new BoxGridCollider(THREE);
  collider.setBoxes([box(0, 0, 1.5), box(4, 0, 0.5)]);

  it('finds no contact in the street between cubes', () => {
    expect(collider.capsuleIntersect(capsule(2.5, 0, 0.75))).toBe(false);
  });

  it('pushes a capsule touching a cube\'s side straight out of that side', () => {
    const hit = collider.capsuleIntersect(capsule(1.6, 0, 0.75));
    expect(hit).not.toBe(false);
    if (!hit) return;
    expect([hit.normal.x, hit.normal.y, hit.normal.z]).toEqual([1, 0, 0]);
    expect(hit.depth).toBeCloseTo(0.22 - 0.1, 9);
  });

  it('lifts a capsule whose feet sank into a cube\'s top', () => {
    const hit = collider.capsuleIntersect(capsule(0.75, 1.4, 0.75));
    expect(hit).not.toBe(false);
    if (!hit) return;
    expect(hit.normal.y).toBe(1);
    expect(hit.depth).toBeCloseTo(0.1, 9);
  });

  it('reports a capsule standing on a cube as touching it from above', () => {
    const hit = collider.capsuleIntersect(capsule(0.75, 1.45, 0.75));
    expect(hit).not.toBe(false);
    if (!hit) return;
    expect(hit.normal.y).toBeGreaterThan(0.99);
  });

  it('measures a ray down to the top of the cube below, and none beside it', () => {
    expect(collider.rayDistance(down(0.75, 3, 0.75))).toBeCloseTo(1.5, 9);
    expect(collider.rayDistance(down(4.25, 3, 0.25))).toBeCloseTo(2.5, 9);
    expect(collider.rayDistance(down(2.5, 3, 0.75))).toBe(Infinity);
  });

  it('does not count a face met from inside, as the octree\'s culled ray test does', () => {
    expect(collider.rayDistance(down(0.75, 1, 0.75))).toBe(Infinity);
    expect(collider.rayDistance(up(0.75, 0.5, 0.75))).toBe(Infinity);
  });

  it('meets a slanted ray at the face it enters', () => {
    const ray = new THREE.Ray(new THREE.Vector3(-1, 0.5, 0.75), new THREE.Vector3(1, 0, 0));
    expect(collider.rayDistance(ray)).toBeCloseTo(1, 9);
  });

  it('forgets the old cubes when given new ones', () => {
    const c = new BoxGridCollider(THREE);
    c.setBoxes([box(0, 0, 1)]);
    c.setBoxes([box(10, 10, 1)]);
    expect(c.rayDistance(down(0.5, 3, 0.5))).toBe(Infinity);
    expect(c.rayDistance(down(10.5, 3, 10.5))).toBeCloseTo(2, 9);
  });
});
