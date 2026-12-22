import { uncompressDeltaChange } from '@app/shared/common.utils';
import { applyTemplateOrder } from './template-order';

// The same vectors pin the backend's encoder (backend api/_ordpool/template-order.test.ts).
describe('applyTemplateOrder', () => {
  it('reads the runs over the reference order', () => {
    const reference = ['a', 'b', 'c', 'd', 'e', 'f', 'x', 'y'];
    expect(applyTemplateOrder(reference, [6, 1, 0, 3, 7, 1, 3, 3])).toEqual(['x', 'a', 'b', 'c', 'y', 'd', 'e', 'f']);
    expect(applyTemplateOrder(['a', 'b', 'c', 'x', 'y'], [3, 1, 0, 1, 2, 1, 1, 1, 4, 1])).toEqual(['x', 'a', 'c', 'b', 'y']);
  });

  it('refuses runs that do not fit the reference', () => {
    const reference = ['a', 'b', 'c'];
    expect(applyTemplateOrder(reference, [0, 2])).toBeNull(); // c missing
    expect(applyTemplateOrder(reference, [0, 2, 1, 2])).toBeNull(); // b twice
    expect(applyTemplateOrder(reference, [0, 2, 1, 1])).toBeNull(); // b twice, c missing, the length right
    expect(applyTemplateOrder(reference, [2, 1, 0, 3])).toBeNull(); // past the end, c twice
    expect(applyTemplateOrder(reference, [1, 2, 0])).toBeNull(); // odd length
    expect(applyTemplateOrder(reference, [-1, 1, 0, 3])).toBeNull();
    expect(applyTemplateOrder(reference, [0, 0, 0, 3])).toBeNull();
  });
});

describe('the delta as the websocket delivers it', () => {
  it('keeps the template order when the delta is unpacked', () => {
    const delta = uncompressDeltaChange(0, { added: [['x', 100, 100, 0, 1, '0', 0]], removed: [], changed: [], ordpoolOrder: [1, 1, 0, 1] });
    expect(delta.ordpoolOrder).toEqual([1, 1, 0, 1]);
    expect('ordpoolOrder' in uncompressDeltaChange(0, { added: [], removed: [], changed: [] })).toBe(false);
  });
});
