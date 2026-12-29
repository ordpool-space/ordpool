import { FactRow } from './cube-face-content';
import { CubeFaces, FaceHost } from './cube-faces';
const THREE = require('three');

/** What each facts face was painted with, in order; jsdom has no 2D canvas. */
const painted: Array<(string | null | undefined)[]> = [];
jest.mock('./cube-face-painter', () => {
  const blank = () => document.createElement('canvas');
  return {
    paintArtifact: blank, paintFee: blank, paintFlow: blank, paintQr: blank,
    paintFacts: (_px: number, _font: string, rows: FactRow[]) => { painted.push(rows.map((r) => r.fiat)); return blank(); },
  };
});

describe('a rate that arrives after the cube was drawn', () => {
  it('repaints the facts face with it, and leaves it alone once disposed', () => {
    let rate: string | null = null;
    let arrive: () => void = () => undefined;
    const unwatch = jest.fn();
    const changed = jest.fn();
    const host: FaceHost = {
      tx: () => ({ txid: 'a'.repeat(64), fee: 954, vsize: 141, value: 40_000, flags: 0n }),
      height: () => 980_455, network: () => '', color: () => undefined, rate: () => ['1', 'sat/vB'],
      fiat: () => rate, watchFiat: (cb) => { arrive = cb; return unwatch; },
      url: () => 'https://ordpool.space/tx/x', detail: () => new Promise(() => undefined), font: 'sans-serif', changed,
    };
    const faces = new CubeFaces(THREE, host, { minShare: 0.01, max: 4, detailMax: 0, px: 16 });
    const box = { x: -0.5, y: 0, z: -4, edge: 1 };
    faces.update(new Map([['a', box]]), () => box, { eye: { x: 0, y: 1, z: 0 }, dir: { x: 0, y: 0, z: -1 }, fov: 60, aspect: 1 });
    expect(painted).toEqual([[null, undefined, null]]);
    changed.mockClear();
    rate = '$0.45';
    arrive();
    expect(painted).toEqual([[null, undefined, null], ['$0.45', undefined, '$0.45']]);
    expect(changed).toHaveBeenCalledTimes(1);
    faces.dispose();
    expect(unwatch).toHaveBeenCalledTimes(1);
  });
});
