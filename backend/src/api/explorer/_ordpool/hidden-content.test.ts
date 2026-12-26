import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkHiddenList, invalidHiddenEntries, isHidden, isHiddenInscription, isHiddenListKnown, loadHiddenList } from './hidden-content';

jest.mock('../../../logger', () => ({ __esModule: true, default: { err: jest.fn() } }));
jest.mock('../../../config', () => ({ __esModule: true, default: { HIDDEN: { INSCRIPTIONS: [] } } }));

// Synthetic ids only -- the matcher is txid-agnostic, so these are dummy
// values. Real hidden ids live in the server config and never enter the repo.
describe('isHiddenInscription', () => {
  const txid = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  const other = '1111111111111111111111111111111111111111111111111111111111111111';

  it('matches a bare txid when the list holds the bare txid', () => {
    expect(isHiddenInscription([txid], txid)).toBe(true);
  });

  it('matches a bare txid request when the list holds the <txid>i0 form', () => {
    // the block-overview atlas requests /content/<txid> (bare)
    expect(isHiddenInscription([`${txid}i0`], txid)).toBe(true);
  });

  it('matches the <txid>i0 request when the list holds the bare txid', () => {
    expect(isHiddenInscription([txid], `${txid}i0`)).toBe(true);
  });

  it('matches a multi-digit inscription index', () => {
    expect(isHiddenInscription([txid], `${txid}i37`)).toBe(true);
  });

  it('matches regardless of letter case', () => {
    expect(isHiddenInscription([txid.toUpperCase()], `${txid.toUpperCase()}I0`)).toBe(true);
  });

  it('finds the entry among several', () => {
    expect(isHiddenInscription([other, `${txid}i0`], `${txid}i2`)).toBe(true);
  });

  it('does not match an unrelated inscription', () => {
    expect(isHiddenInscription([txid], `${other}i0`)).toBe(false);
  });

  it('does not match a malformed / non-hex id', () => {
    expect(isHiddenInscription([txid], 'not-a-txid')).toBe(false);
  });

  it('an empty list matches nothing', () => {
    expect(isHiddenInscription([], `${txid}i0`)).toBe(false);
  });
});

describe('checkHiddenList', () => {
  const txid = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  // A value that must never reach the log, whatever the entry looks like.
  const typo = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbee';
  const logger = jest.requireMock('../../../logger').default as { err: jest.Mock };

  beforeEach(() => logger.err.mockClear());

  it('accepts txids and inscription ids in any letter case', () => {
    expect(invalidHiddenEntries([txid, `${txid}i0`, `${txid}i37`, txid.toUpperCase(), `${txid.toUpperCase()}I2`])).toEqual([]);
  });

  it('names the positions of entries that hide nothing', () => {
    expect(invalidHiddenEntries([txid, typo, ` ${txid}`, `${txid}i`, `${txid}x`, 42, '', `${txid}i0`])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('logs one error per invalid entry by position, never its value', () => {
    checkHiddenList([txid, typo, `${txid}i0`, `https://x/${txid}`]);
    expect(logger.err.mock.calls).toEqual([
      ['HIDDEN.INSCRIPTIONS entry at position 1 is not a txid or inscription id; it hides nothing', 'Ordpool'],
      ['HIDDEN.INSCRIPTIONS entry at position 3 is not a txid or inscription id; it hides nothing', 'Ordpool'],
    ]);
    expect(JSON.stringify(logger.err.mock.calls)).not.toContain('deadbeef');
  });

  it('logs nothing for a valid list', () => {
    checkHiddenList([txid, `${txid}i0`]);
    expect(logger.err).not.toHaveBeenCalled();
  });

  it('reports a list that is not an array', () => {
    checkHiddenList('deadbeef');
    expect(logger.err.mock.calls).toEqual([['HIDDEN.INSCRIPTIONS is not a list; nothing is hidden', 'Ordpool']]);
  });
});

describe('the hidden list of a file', () => {
  const A = 'ab'.repeat(32);
  const B = 'cd'.repeat(32);
  const C = 'ef'.repeat(32);
  const logger = jest.requireMock('../../../logger').default as { err: jest.Mock };
  const config = jest.requireMock('../../../config').default as { HIDDEN: { INSCRIPTIONS: string[] } };
  const env = process.env;
  let dir: string;

  beforeEach(() => {
    logger.err.mockClear();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-'));
    process.env = { ...env, NODE_ENV: 'production' };
    delete process.env.HIDDEN_LIST_FILE;
  });
  afterEach(() => {
    process.env = env;
    config.HIDDEN.INSCRIPTIONS = [];
    fs.rmSync(dir, { recursive: true });
    loadHiddenList();
  });

  function load(text: string): void {
    process.env.HIDDEN_LIST_FILE = path.join(dir, 'list');
    fs.writeFileSync(process.env.HIDDEN_LIST_FILE, text);
    loadHiddenList();
  }

  it('hides every form of its ids and nothing else', () => {
    load(`${A}\n\n  ${B.toUpperCase()}i7 \r\n`);
    expect(isHiddenListKnown()).toBe(true);
    expect([A, `${A}i0`, `${A.toUpperCase()}i12`, B, `${B}i0`].map(isHidden)).toEqual([true, true, true, true, true]);
    expect([C, `${C}i0`, 'x', ''].map(isHidden)).toEqual([false, false, false, false]);
    expect(logger.err).not.toHaveBeenCalled();
  });

  it('an empty file hides nothing', () => {
    load('');
    expect([isHiddenListKnown(), isHidden(A)]).toEqual([true, false]);
    expect(logger.err).not.toHaveBeenCalled();
  });

  it('the ids of the configuration are hidden as well', () => {
    config.HIDDEN.INSCRIPTIONS = [`${B}i0`];
    load(A);
    expect([A, B, C].map(isHidden)).toEqual([true, true, false]);
  });

  it.each([
    ['a character short', A.slice(1)], ['a comment', '# note'], ['two ids on one line', `${A} ${B}`], ['a link', `https://x/${A}`], ['no index', `${A}i`],
  ])('one invalid line (%s): the list is not known, and the log names the line only', (_name, line) => {
    load(`${B}\n${line}\n${C}`);
    expect([isHiddenListKnown(), isHidden(C)]).toEqual([false, true]);
    expect(logger.err.mock.calls).toEqual([['Line 2 of the hidden list is not a txid or inscription id; content is not served', 'Ordpool']]);
  });

  it('a missing file: the list is not known', () => {
    process.env.HIDDEN_LIST_FILE = path.join(dir, 'missing');
    loadHiddenList();
    expect([isHiddenListKnown(), isHidden(C)]).toEqual([false, true]);
    expect(logger.err.mock.calls).toEqual([['The hidden list cannot be read (ENOENT); content is not served', 'Ordpool']]);
  });

  it('no file named: not known in production, nothing hidden elsewhere', () => {
    loadHiddenList();
    expect([isHiddenListKnown(), isHidden(C)]).toEqual([false, true]);
    expect(logger.err.mock.calls).toEqual([['HIDDEN_LIST_FILE is not set; content is not served', 'Ordpool']]);
    process.env.NODE_ENV = 'development';
    loadHiddenList();
    expect([isHiddenListKnown(), isHidden(C)]).toEqual([true, false]);
  });
});
