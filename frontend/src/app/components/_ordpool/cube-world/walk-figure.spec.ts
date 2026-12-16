import * as THREE from 'three';
import { FigureWalk, WalkFigure, WalkFigureSlot } from './walk-figure';

// The slot is what both walking views use: loads once, stands the figure at
// the start, follows the walker, hides in the overview. The figure itself is
// replaced by a stand-in that records what it is told.

class FakeFigure {
  readonly root = new THREE.Group();
  visible = false;
  updates: Array<{ feet: { x: number; y: number; z: number }; state: string }> = [];
  faced: number[] = [];
  disposed = false;
  update(_dt: number, feet: { x: number; y: number; z: number }, _v: unknown, state: string): void { this.updates.push({ feet, state }); }
  face(yaw: number): void { this.faced.push(yaw); }
  dispose(): void { this.disposed = true; }
}

function setUp() {
  const scene = new THREE.Scene();
  const walk: FigureWalk = {
    capsule: { start: { x: 1, y: 0.22, z: 2 }, radius: 0.22 },
    velocity: { x: 0, z: 0 },
    playerState: 'walking',
    yaw: 0,
    spawnEye: () => ({ x: 5, y: 0.58, z: 9 }),
  };
  const fake = new FakeFigure();
  let resolve!: (f: WalkFigure) => void;
  const loads = jest.fn(() => new Promise<WalkFigure>((r) => { resolve = r; }));
  const slot = new WalkFigureSlot(THREE, scene, walk, 0.8, '#FF9900', loads);
  const arrive = async () => { resolve(fake as unknown as WalkFigure); await Promise.resolve(); await Promise.resolve(); };
  return { scene, slot, fake, loads, arrive };
}

describe('WalkFigureSlot', () => {
  it('loads the figure once, and only when the walk is asked for', async () => {
    const { slot, loads, arrive } = setUp();
    expect(loads).not.toHaveBeenCalled();
    slot.show();
    slot.show();
    await arrive();
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it('stands the figure at the start, feet on the floor, facing into the world, once it arrives', async () => {
    const { scene, slot, fake, arrive } = setUp();
    slot.show();
    await arrive();
    expect(scene.children).toContain(fake.root);
    expect(fake.visible).toBe(true);
    expect(fake.faced).toEqual([0]);
    expect(fake.updates[0]).toEqual({ feet: { x: 5, y: 0, z: 9 }, state: 'idle' });
  });

  it('follows the walker: feet at the bottom of the capsule, the walk\'s state', async () => {
    const { slot, fake, arrive } = setUp();
    slot.show();
    await arrive();
    slot.frame(1 / 60);
    expect(fake.updates[fake.updates.length - 1]).toEqual({ feet: { x: 1, y: 0, z: 2 }, state: 'walking' });
  });

  it('hides in the overview and does not move while hidden', async () => {
    const { slot, fake, arrive } = setUp();
    slot.show();
    await arrive();
    slot.hide();
    const before = fake.updates.length;
    slot.frame(1 / 60);
    expect(fake.visible).toBe(false);
    expect(fake.updates.length).toBe(before);
  });

  it('drops a figure that arrives after the view was torn down', async () => {
    const { scene, slot, fake, arrive } = setUp();
    slot.show();
    slot.dispose();
    await arrive();
    expect(fake.disposed).toBe(true);
    expect(scene.children).not.toContain(fake.root);
  });
});

describe('WalkFigure shadow', () => {
  it('casts a shadow from the body\'s depth pass, not from its grid lines', () => {
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1)));
    const Ctor = WalkFigure as unknown as new (t: typeof THREE, s: THREE.Object3D, c: THREE.AnimationClip[], col: THREE.Color, h: number) => WalkFigure;
    const figure = new Ctor(THREE, scene, [], new THREE.Color('#FF9900'), 0.8);
    const meshes: THREE.Mesh[] = [];
    figure.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    expect(meshes.map((m) => [m.renderOrder, m.castShadow])).toEqual([[2, false], [1, true]]);
  });
});

describe('WalkFigureSlot shadow', () => {
  it('asks for the shadow to be drawn again whenever the figure moves, appears or goes', async () => {
    const scene = new THREE.Scene();
    const walk: FigureWalk = { capsule: { start: { x: 0, y: 0.22, z: 0 }, radius: 0.22 }, velocity: { x: 0, z: 0 }, playerState: 'idle', yaw: 0, spawnEye: () => ({ x: 0, y: 0.58, z: 0 }) };
    const moved = jest.fn();
    const slot = new WalkFigureSlot(THREE, scene, walk, 0.8, '#FF9900', () => Promise.resolve(new FakeFigure() as unknown as WalkFigure), moved);
    slot.show();
    await Promise.resolve(); await Promise.resolve();
    const afterLoad = moved.mock.calls.length;
    expect(afterLoad).toBe(1);
    slot.frame(1 / 60);
    expect(moved.mock.calls.length).toBe(afterLoad + 1);
    slot.hide();
    expect(moved.mock.calls.length).toBe(afterLoad + 2);
  });
});
