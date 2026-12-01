import { checkHiddenList, invalidHiddenEntries, isHiddenInscription } from './hidden-content';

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
