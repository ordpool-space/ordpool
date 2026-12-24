import fs from 'fs';
import path from 'path';
import logger from '../../logger';
import { usablePools } from './usable-pools';

const POOL = { id: 7, name: 'A Pool', link: '', addresses: [], tags: ['/A Pool/'] };

describe('usablePools', () => {
  let err: jest.SpyInstance;
  beforeEach(() => { err = jest.spyOn(logger, 'err').mockImplementation(() => undefined as any); });
  afterEach(() => err.mockRestore());

  test('every entry of the bundled list is usable', () => {
    const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'pools-v2.json'), 'utf8'));
    expect(usablePools(list)).toEqual(list);
    expect(err).not.toHaveBeenCalled();
  });

  test.each<[string, unknown]>([
    ['null', null],
    ['a text', 'A Pool'],
    ['no id', { ...POOL, id: undefined }],
    ['id 0, which is the unknown pool', { ...POOL, id: 0 }],
    ['an id the column does not hold', { ...POOL, id: 2 ** 31 }],
    ['no name', { ...POOL, name: undefined }],
    ['a name without a letter or digit', { ...POOL, name: '...' }],
    ['a name the column does not hold', { ...POOL, name: 'a'.repeat(51) }],
    ['no link', { ...POOL, link: null }],
    ['a link the column does not hold', { ...POOL, link: 'a'.repeat(256) }],
    ['tags as text', { ...POOL, tags: '/A Pool/' }],
    ['an empty tag', { ...POOL, tags: [''] }],
    ['a tag of spaces', { ...POOL, tags: ['  '] }],
    ['a tag that is a number', { ...POOL, tags: [7] }],
    ['no addresses', { ...POOL, addresses: undefined }],
    ['a list the column does not hold', { ...POOL, addresses: Array(2000).fill('a'.repeat(40)) }],
    ['the id of an earlier entry', { ...POOL, id: 1, name: 'B Pool' }],
  ])('an entry with %s is left out and reported, the others stay', (_, entry) => {
    const first = { ...POOL, id: 1 }, last = { ...POOL, id: 3 };
    expect(usablePools([first, entry, last])).toEqual([first, last]);
    expect(err).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/^Entry 1 of the mining pool list is not usable and left out: /));
  });

  test('the longest name and link the columns hold are usable', () => {
    const pool = { ...POOL, name: 'a'.repeat(50), link: 'a'.repeat(255) };
    expect(usablePools([pool])).toEqual([pool]);
  });
});
