import { OrdpoolTransactionFlags } from 'ordpool-parser';
import { slotRect } from './cube-image-atlas';
import { cubeImageKind } from '../mempool-3d/mempool-3d.component';

describe('cube image atlas', () => {
  it('maps a slot inside its 1 px gutter to texture coordinates, v running up from the canvas bottom', () => {
    // Slot at the canvas's top-left 128 px of 1024: the image's inner 126 px.
    expect(slotRect(0, 0, 128, 1024)).toEqual({ u: 1 / 1024, v: 1 - 127 / 1024, size: 126 / 1024 });
    // The bottom-right slot ends one pixel above the canvas's bottom edge.
    const r = slotRect(896, 896, 128, 1024);
    expect(r.v).toBe(1 / 1024);
    expect(r.u + r.size).toBe(1023 / 1024);
  });

  it('takes the image route from the image flags in the 2D drawing\'s order', () => {
    const F = OrdpoolTransactionFlags;
    expect(cubeImageKind(F.ordpool_inscription_image | F.ordpool_stamp_image)).toBe('inscription');
    expect(cubeImageKind(F.ordpool_stamp_image)).toBe('stamp');
    expect(cubeImageKind(F.ordpool_atomical_image)).toBe('atomical');
    expect(cubeImageKind(F.ordpool_inscription | F.ordpool_inscription_text)).toBe(null);
  });
});
