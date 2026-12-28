import { createCatHash, MooncatParser } from 'ordpool-parser';
import { catCells } from './cube-cat';
import { prominentCubes } from './cube-faces';
import { CubeBoxNow } from './cube-field';
const genesisCat = require('./fixtures/tx-genesis-cat.json');

/** Which cubes carry faces: by their size on screen, in view, with a margin for the ones already dressed. */
describe('cube faces: choosing the cubes', () => {
  const view = { eye: { x: 0, y: 1, z: 0 }, dir: { x: 0, y: 0, z: -1 }, fov: 60, aspect: 1 };
  const box = (x: number, z: number, edge: number): CubeBoxNow => ({ x, y: 0, z, edge });

  it('takes cubes in front that fill enough of the view, the largest first', () => {
    const boxes = new Map([
      ['near', box(-0.5, -4, 1)],
      ['big', box(-1, -8, 4)],
      ['far', box(-0.5, -60, 1)],
    ]);
    expect(prominentCubes(boxes, view, 0.08).map((c) => c.id)).toEqual(['big', 'near']);
  });

  it('skips a cube behind the camera or beside the view', () => {
    const boxes = new Map([
      ['behind', box(-0.5, 4, 1)],
      ['beside', box(30, -3, 1)],
      ['ahead', box(-0.5, -4, 1)],
    ]);
    expect(prominentCubes(boxes, view, 0.01).map((c) => c.id)).toEqual(['ahead']);
  });

  it('keeps a dressed cube a little below the threshold, and ranks it above an equal newcomer', () => {
    const boxes = new Map([
      ['a', box(-2, -9, 1)],
      ['b', box(1, -9, 1)],
    ]);
    const share = prominentCubes(boxes, view, 0)[0].share;
    // Just above the share: neither qualifies fresh, the dressed one stays.
    expect(prominentCubes(boxes, view, share * 1.1, new Set(['b'])).map((c) => c.id)).toEqual(['b']);
    expect(prominentCubes(boxes, view, share * 0.5, new Set(['b'])).map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('takes the cube pointed at first, however small it appears, but not one out of view', () => {
    const boxes = new Map([
      ['big', box(-1, -8, 4)],
      ['small', box(-0.5, -60, 1)],
      ['behind', box(-0.5, 4, 1)],
    ]);
    expect(prominentCubes(boxes, view, 0.08, new Set(['big']), 'small').map((c) => c.id)).toEqual(['small', 'big']);
    expect(prominentCubes(boxes, view, 0.08, new Set(), 'behind').map((c) => c.id)).toEqual(['big']);
  });
});

describe('cube cat', () => {
  it('builds the genesis cat from its drawn pixels, the bottom row at y 0', () => {
    // The genesis cat, as captured in fixtures/tx-genesis-cat.json.
    const txid = genesisCat.txid;
    const blockHash = genesisCat.status.block_hash;
    const pixels = MooncatParser.parse(createCatHash(txid, blockHash), 1).catData;
    const drawn = pixels.flat().filter((c) => c !== null).length;
    const cells = catCells(pixels);
    expect(cells.length).toBe(drawn);
    // The top row of the image is the highest y.
    const firstRow = pixels.findIndex((row) => row.some((c) => c !== null));
    expect(Math.max(...cells.map((c) => c.y))).toBe(pixels.length - 1 - firstRow);
  });
});
