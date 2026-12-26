import { getEmptyStats, OrdpoolStats } from 'ordpool-parser';
import { GROUP_CONCAT_MAX_LEN } from '../database';
import logger from '../logger';
import repository, { ORDPOOL_ACTIVITY_DB_FIELDS, ORDPOOL_STATS_COLUMNS, OrdpoolBlockStats, OrdpoolDatabaseBlock } from './OrdpoolBlocksRepository';

const LISTS = {
  runeMintActivity: '840000:1,2',
  brc20MintActivity: 'ordi,3',
  src20MintActivity: 'kevin,4',
  cat21MintActivity: 'c1|100|400',
  runeEtchAttempts: 'e1|1:1|NAME||||||||||',
  brc20DeployAttempts: 'b1|ordi|21000000|1000|18',
  src20DeployAttempts: 's1|kevin|1000|10|0',
};

const readers: Record<keyof typeof LISTS, (s: OrdpoolStats) => unknown[] | undefined> = {
  runeMintActivity: (s) => s.runes.runeMintActivity,
  brc20MintActivity: (s) => s.brc20.brc20MintActivity,
  src20MintActivity: (s) => s.src20.src20MintActivity,
  cat21MintActivity: (s) => s.cat21.minimalCat21MintActivity,
  runeEtchAttempts: (s) => s.runes.runeEtchAttempts,
  brc20DeployAttempts: (s) => s.brc20.brc20DeployAttempts,
  src20DeployAttempts: (s) => s.src20.src20DeployAttempts,
};
const names = Object.keys(LISTS) as (keyof typeof LISTS)[];

function read(lists: Record<string, unknown>): OrdpoolBlockStats {
  const empty = getEmptyStats();
  const columns = Object.fromEntries(ORDPOOL_STATS_COLUMNS.map((c) => [c.alias, c.val(empty)]));
  return repository.formatDbBlockIntoOrdpoolStats({ height: 820638, ...columns, analyserVersion: 1, ...lists } as unknown as OrdpoolDatabaseBlock)!;
}

describe('the activity lists of a block read from the database', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  it.each(['brc20', 'src20'] as const)('%s deploy amounts come back unescaped, exactly once', (kind) => {
    const list = 'tx1|ORBI|21%2C090%2C109.42069|1%7C0|1%25,tx2|code|1%252C0||';
    const stats = read({ ...LISTS, [`${kind}DeployAttempts`]: list });
    const deploys = kind === 'brc20' ? stats.brc20.brc20DeployAttempts : stats.src20.src20DeployAttempts;
    expect(deploys[0]).toEqual({ txId: 'tx1', ticker: 'ORBI', maxSupply: '21,090,109.42069', mintLimit: '1|0', decimals: '1%' });
    expect(deploys[1].maxSupply).toBe('1%2C0');
    expect('incompleteLists' in stats).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(names)('%s: an entry cut off at the end is left out and logged, the entries before it stay', (name) => {
    const cut = LISTS[name].includes('|') ? LISTS[name].split('|')[0] : LISTS[name].split(',')[0];
    const stats = read({ ...LISTS, [name]: `${LISTS[name]},${cut}` });
    expect(readers[name](stats)).toHaveLength(1);
    expect(stats.incompleteLists).toEqual([name]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(`Cannot read ${name} of block 820638 completely: 1 of `);
  });

  it.each([
    ['exactly at the limit', GROUP_CONCAT_MAX_LEN, 1],
    ['three bytes below, where a cut before a four-byte character ends', GROUP_CONCAT_MAX_LEN - 3, 1],
    ['four bytes below, which no cut leaves', GROUP_CONCAT_MAX_LEN - 4, 0],
  ])('a list %s is told apart by its length alone', (_name, bytes, warnings) => {
    // Two bytes per character, so counting characters instead of bytes fails here.
    const odd = bytes % 2 === 0 ? '' : 'x';
    const compact = 'ü'.repeat((bytes - 2 - odd.length) / 2) + odd + ',1';
    expect(Buffer.byteLength(compact)).toBe(bytes);
    const stats = read({ ...LISTS, brc20MintActivity: compact });
    expect(stats.brc20.brc20MintActivity).toHaveLength(1);
    expect(stats.incompleteLists).toEqual(warnings ? ['brc20MintActivity'] : undefined);
    expect(warn).toHaveBeenCalledTimes(warnings);
  });

  it('a block without any activity is read without a warning', () => {
    const stats = read(Object.fromEntries(names.map((name) => [name, null])));
    expect(names.map((name) => readers[name](stats))).toEqual(names.map(() => []));
    expect('incompleteLists' in stats).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(names)('an unreadable %s stays empty, is logged, and leaves the other six lists alone', (broken) => {
    const stats = read({ ...LISTS, [broken]: 5 });
    for (const name of names) {
      expect([name, readers[name](stats)?.length]).toEqual([name, name === broken ? 0 : 1]);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(`Cannot read ${broken} of block 820638`);
    expect(stats.incompleteLists).toEqual([broken]);
  });

  it('every free text of a deploy is escaped in SQL', () => {
    for (const table of ['brc20_deploy', 'src20_deploy']) {
      for (const column of ['ticker', 'max_supply', 'mint_limit', 'decimals']) {
        expect(ORDPOOL_ACTIVITY_DB_FIELDS).toContain(`REPLACE(REPLACE(REPLACE(${table}.${column}, '%', '%25'), ',', '%2C'), '|', '%7C')`);
      }
    }
  });
});
