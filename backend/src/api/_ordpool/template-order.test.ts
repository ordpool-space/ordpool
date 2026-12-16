import { templateOrderRuns } from './template-order';

// The same vectors pin the frontend's decoder (frontend template-order.spec.ts).
describe('templateOrderRuns', () => {
  it('encodes added transactions selected ahead of kept ones as runs over the reference order', () => {
    // reference: a b c d e f (kept, previous order), then x y (added)
    const prev = ['a', 'b', 'c', 'd', 'e', 'f'];
    const next = ['x', 'a', 'b', 'c', 'y', 'd', 'e', 'f'];
    expect(templateOrderRuns(prev, next, ['x', 'y'])).toEqual([6, 1, 0, 3, 7, 1, 3, 3]);
  });

  it('leaves out removed transactions and follows kept ones that changed places', () => {
    // reference: a b c (d removed), then x y
    expect(templateOrderRuns(['a', 'b', 'c', 'd'], ['x', 'a', 'c', 'b', 'y'], ['x', 'y'])).toEqual([3, 1, 0, 1, 2, 1, 1, 1, 4, 1]);
  });

  it('sends nothing when the reference order is the template order', () => {
    expect(templateOrderRuns(['a', 'b'], ['a', 'b', 'x'], ['x'])).toBeUndefined();
    expect(templateOrderRuns(['a', 'b'], ['b'], [])).toBeUndefined();
    expect(templateOrderRuns([], [], [])).toBeUndefined();
  });

  it('sends nothing when the new block is not the reference\'s transactions', () => {
    // x is in the new block but not announced as added
    expect(templateOrderRuns(['a', 'b'], ['x', 'a', 'b'], [])).toBeUndefined();
    // y is announced as added but not in the new block
    expect(templateOrderRuns(['a'], ['a', 'x'], ['x', 'y'])).toBeUndefined();
  });

  it('needs few runs for a large block with a few insertions', () => {
    const prev = Array.from({ length: 3000 }, (_, i) => `t${i}`);
    const next = [...prev.slice(0, 10), 'n1', ...prev.slice(10, 2000), 'n2', ...prev.slice(2000)];
    expect(templateOrderRuns(prev, next, ['n1', 'n2'])).toEqual([0, 10, 3000, 1, 10, 1990, 3001, 1, 2000, 1000]);
  });
});
