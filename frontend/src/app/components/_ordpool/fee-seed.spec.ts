import { FeeSeed } from './fee-seed';

/**
 * The fee field's first value comes from the first fee recommendation, and it
 * never lands under the cursor: a rate typed while the recommendation arrives
 * stays as typed (cat21.space saw "100" become "5100" sat/vB).
 */
describe('FeeSeed', () => {
  let applied: number[];
  let seed: FeeSeed;

  beforeEach(() => {
    applied = [];
    seed = new FeeSeed((rate) => applied.push(rate));
  });

  it('applies the first recommendation to an untouched field', () => {
    seed.offer(5);
    expect(applied).toEqual([5]);
  });

  it('applies only the first recommendation', () => {
    seed.offer(5);
    seed.offer(7);
    expect(applied).toEqual([5]);
  });

  it('waits while the field has focus, and applies on blur when nobody set a rate', () => {
    seed.focus();
    seed.offer(5);
    expect(applied).toEqual([]);
    seed.blur();
    expect(applied).toEqual([5]);
  });

  it('never applies after a rate was typed while the field had focus', () => {
    seed.focus();
    seed.offer(5);
    seed.userSet();
    seed.blur();
    expect(applied).toEqual([]);
  });

  it('never applies after a rate was set before the recommendation arrived', () => {
    seed.userSet();
    seed.offer(5);
    expect(applied).toEqual([]);
  });

  it('a blur without a recommendation applies nothing, the next recommendation does', () => {
    seed.focus();
    seed.blur();
    expect(applied).toEqual([]);
    seed.offer(5);
    expect(applied).toEqual([5]);
  });
});
