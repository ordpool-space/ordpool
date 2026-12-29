import * as THREE from 'three';
import { CubeFaces, FaceHost, FaceView } from './cube-faces';
import { CubeField } from './cube-field';
import { CubeTarget } from './cube-motion';

/** jsdom has no 2D canvas. */
jest.mock('./cube-face-painter', () => {
  const blank = () => document.createElement('canvas');
  return { paintArtifact: blank, paintFacts: blank, paintFee: blank, paintFlow: blank, paintQr: blank };
});

/** Which moving cubes carry faces: the real field and its motion, chosen at every point of it. */
describe('cube faces on moving cubes', () => {
  const host: FaceHost = {
    tx: (id) => ({ txid: id.repeat(64), fee: 954, vsize: 141, value: 40_000, flags: 0n }),
    height: () => 980_455, network: () => '', color: () => undefined, rate: () => ['1', 'sat/vB'],
    fiat: () => null, watchFiat: () => () => undefined,
    url: () => 'https://ordpool.space/tx/x', detail: () => new Promise(() => undefined), font: 'sans-serif', changed: () => undefined,
  };
  const colors = new Map([['a', [1, 0, 0] as const]]);
  const at = (x: number, z: number): Map<string, CubeTarget> => new Map([['a', { x, z, size: 1.5 }]]);
  /** Above the floor, looking straight down on x 0, z 0: a falling cube passes close by. */
  const above: FaceView = { eye: { x: 0.5, y: 12, z: 0.5 }, dir: { x: 0, y: -1, z: 0 }, fov: 60, aspect: 1 };
  /** On the floor, looking along -z. */
  const ahead: FaceView = { eye: { x: 0.5, y: 0.5, z: 0 }, dir: { x: 0, y: 0, z: -1 }, fov: 60, aspect: 1 };
  const setUp = (minShare: number) => {
    const field = new CubeField(THREE, 4, { moveMs: 1000, fallMs: 1000, leaveMs: 1000, staggerMs: 0, dropHeight: 20 });
    const faces = new CubeFaces(THREE, host, { minShare, max: 4, detailMax: 0, px: 16 });
    const choose = (now: number, view: FaceView) => {
      field.update(now);
      faces.update(field.restingBoxes(), (id) => field.boxOf(id, now), view);
      return faces.state.map((c) => c.id);
    };
    return { field, faces, choose };
  };

  it('never dresses a falling cube that is too small where it lands, however near it passes', () => {
    // At rest the cube spans 1 / (11 * 1.1547) = 0.0787 of the view: under the 0.08 that dresses it, over the 0.06 that keeps it.
    const { field, choose } = setUp(0.08);
    field.setLayout(at(0, 0), colors, 0);
    for (let now = 0; now <= 1100; now += 10) expect([now, choose(now, above)]).toEqual([now, []]);
  });

  it('dresses a falling cube that is large enough where it lands, drawn where the cube is now', () => {
    const { field, faces, choose } = setUp(0.07);
    field.setLayout(at(0, 0), colors, 0);
    expect(choose(500, above)).toEqual(['a']);
    expect(faces.group.children[0].position.y).toBeCloseTo(15, 1);
    expect(choose(1100, above)).toEqual(['a']);
    expect(faces.group.children[0].position.y).toBeCloseTo(0, 1);
  });

  it('keeps the faces of a cube that glides away until it is out of reach', () => {
    const { field, choose } = setUp(0.08);
    field.setLayout(at(0, -4), colors, 0);
    expect(choose(1100, ahead)).toEqual(['a']);
    field.setLayout(at(0, -60), colors, 2000);
    expect(choose(2100, ahead)).toEqual(['a']);
    expect(choose(2900, ahead)).toEqual([]);
    expect(choose(3100, ahead)).toEqual([]);
  });
});
