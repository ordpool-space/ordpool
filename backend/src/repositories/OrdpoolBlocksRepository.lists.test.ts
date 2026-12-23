import { compactToBrc20DeployAttempts, compactToSrc20DeployAttempts, getEmptyStats, OrdpoolStats } from 'ordpool-parser';
import logger from '../logger';
import repository, { ORDPOOL_ACTIVITY_DB_FIELDS, ORDPOOL_STATS_COLUMNS, OrdpoolDatabaseBlock } from './OrdpoolBlocksRepository';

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

function read(lists: Record<string, unknown>): OrdpoolStats {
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
    expect(warn).not.toHaveBeenCalled();
  });

  // The day this turns red, ordpool-parser unescapes the amounts itself:
  // unescapeDeployAmounts has to go in the same commit as the pin.
  it('ordpool-parser leaves the amounts of a deploy escaped', () => {
    const [brc20] = compactToBrc20DeployAttempts('tx|t|1%2C0|2%2C0|3%2C0');
    const [src20] = compactToSrc20DeployAttempts('tx|t|1%2C0|2%2C0|3%2C0');
    for (const deploy of [brc20, src20]) {
      expect([deploy.maxSupply, deploy.mintLimit, deploy.decimals]).toEqual(['1%2C0', '2%2C0', '3%2C0']);
    }
  });

  it.each(names)('an unreadable %s stays empty, is logged, and leaves the other six lists alone', (broken) => {
    const stats = read({ ...LISTS, [broken]: 5 });
    for (const name of names) {
      expect([name, readers[name](stats)?.length]).toEqual([name, name === broken ? 0 : 1]);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(`Cannot read ${broken} of block 820638`);
  });

  it('every free text of a deploy is escaped in SQL', () => {
    for (const table of ['brc20_deploy', 'src20_deploy']) {
      for (const column of ['ticker', 'max_supply', 'mint_limit', 'decimals']) {
        expect(ORDPOOL_ACTIVITY_DB_FIELDS).toContain(`REPLACE(REPLACE(REPLACE(${table}.${column}, '%', '%25'), ',', '%2C'), '|', '%7C')`);
      }
    }
  });
});
