import { printValue } from './printable-value';

describe('printValue', () => {
  it.each([
    ['text', 'plain', 'plain'],
    ['a number', 7, '7'],
    ['a 64-bit integer', 9007199254740993n, '9007199254740993'],
    ['false', false, 'false'],
    ['nothing', null, ''],
    ['bytes', new Uint8Array([0, 171]), '00ab'],
    ['a map', { a: [1, 'b'] }, '{"a":[1,"b"]}'],
    ['a map with a 64-bit integer', { a: 9007199254740993n }, '{"a":"9007199254740993"}'],
    ['a map with bytes', { a: new Uint8Array([0, 171]) }, '{"a":"00ab"}'],
    ['a map with keys named like methods', { toString: 1, valueOf: 'x', toJSON: 2, big: 9007199254740993n }, '{"toString":1,"valueOf":"x","toJSON":2,"big":"9007199254740993"}'],
  ])('prints %s', (_, value, text) => expect(printValue(value)).toBe(text));

  it('names a value that is nested too deeply', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100000; i++) { deep = [deep]; }
    expect(printValue(deep)).toBe('(nested too deeply to show)');
  });
});
