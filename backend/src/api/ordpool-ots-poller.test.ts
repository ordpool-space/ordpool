import ordpoolOtsPoller, { CalendarResponse, KNOWN_CALENDARS } from './ordpool-ots-poller';
import ordpoolOtsTxidSet from './ordpool-ots-txid-set';
import ordpoolOtsRepository from '../repositories/OrdpoolOtsRepository';
import config from '../config';
import logger from '../logger';

jest.mock('../repositories/OrdpoolOtsRepository', () => ({
  __esModule: true,
  default: {
    upsertPending: jest.fn().mockResolvedValue(undefined),
    upsertConfirmed: jest.fn().mockResolvedValue(undefined),
    getByTxid: jest.fn().mockResolvedValue(null),
    getAllTxids: jest.fn().mockResolvedValue([]),
    getConfirmedZeroFeeRows: jest.fn().mockResolvedValue([]),
    repairFee: jest.fn().mockResolvedValue(true),
    getConfirmedOutsideChain: jest.fn().mockResolvedValue([]),
    moveToBlock: jest.fn().mockResolvedValue(true),
  },
}));

const repoMock = ordpoolOtsRepository as jest.Mocked<typeof ordpoolOtsRepository>;

/** Helper: build a stub fetch that returns a fixed response per URL (calendar JSON or electrs /tx). */
function stubFetch(byUrl: Record<string, any>): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    const r = byUrl[url];
    if (!r) throw new Error(`unexpected URL: ${url}`);
    if (typeof r.status === 'number') {
      return new Response('{}', { status: r.status });
    }
    return new Response(JSON.stringify(r));
  }) as any;
}

const TIP = '7f909ce454f6c88a6f6721e2e4527ac0a76ca6460a0f0bbdf94978aeae58081e';
const TXID_CONF = '8d8ce7ac7b68335a040243f31e7e3a2ba8fb82166ca569e7c8b80361b90e8b9f';
const TXID_PENDING = '914a3f3575a1da92035a57bd758da8588fd11776927ab880915f97e66612f773';
const TXID_OTHER = '054cc18a8162887917a1e6e5c60389bb4b6647167e6936d231466d7b2710f413';

// Each calendar commit tx carries its OWN 32-byte Merkle root in its OP_RETURN;
// the poller reads that (not the calendar tip) via electrs.
const REAL_ROOT_CONF = 'a1'.repeat(32);
const REAL_ROOT_PENDING = 'b2'.repeat(32);
const ELECTRS_BASE = config.ESPLORA.REST_API_URL.replace(/\/$/, '');
const electrsTxUrl = (txid: string): string => `${ELECTRS_BASE}/tx/${txid}`;

/**
 * electrs /tx response shaped like a calendar commit whose OP_RETURN carries
 * `root`, in the block electrs names for it.
 */
const ELECTRS_BLOCK = { confirmed: true, block_hash: 'c'.repeat(64), block_height: 948192, block_time: 1778100000 };
function calendarCommitTx(txid: string, root: string, fee = 159, weight = 935, status: any = ELECTRS_BLOCK): any {
  return {
    txid,
    status,
    // electrs reports what the tx paid; 159 sats over 935 WU (233.75 vB) is 0.68 sat/vB
    fee,
    weight,
    vin: [{ txid: 'prev'.padEnd(64, '0') }],
    vout: [
      { value: 546, scriptpubkey: '0014' + '0'.repeat(40) },   // P2WPKH change
      { value: 0, scriptpubkey: '6a20' + root },                // OP_RETURN + 32-byte root
    ],
  };
}

const ALICE = KNOWN_CALENDARS.find(c => c.nickname === 'alice')!;
const BOB = KNOWN_CALENDARS.find(c => c.nickname === 'bob')!;
const FINNEY = KNOWN_CALENDARS.find(c => c.nickname === 'finney')!;
const CATALLAXY = KNOWN_CALENDARS.find(c => c.nickname === 'catallaxy')!;

function emptyResponse(): CalendarResponse {
  return { tip: TIP, transactions: [], most_recent_tx: 'None' };
}

beforeEach(() => {
  jest.clearAllMocks();
  ordpoolOtsTxidSet.reset();
  // Default: every calendar returns an empty response so per-test stubs can override one.
  ordpoolOtsPoller.setFetch(stubFetch({
    [ALICE.url]: emptyResponse(),
    [BOB.url]: emptyResponse(),
    [FINNEY.url]: emptyResponse(),
    [CATALLAXY.url]: emptyResponse(),
  }));
});

describe('OrdpoolOtsPoller.tick()', () => {

  it('records every confirmed tx from the transactions[] array as upsertConfirmed', async () => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: {
        tip: TIP,
        transactions: [{
          txid: TXID_CONF,
          confirmations: 3,
          blockhash: '0'.repeat(64),
          blockheight: 948192,
          blocktime: 1778100000,
          fee: -159,                       // calendar serves negative; poller normalises to positive
          feerate: '0.68',
        }],
        most_recent_tx: 'None',
      },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
      [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF),
    }));

    const results = await ordpoolOtsPoller.tick();

    expect(repoMock.upsertConfirmed).toHaveBeenCalledTimes(1);
    expect(repoMock.upsertConfirmed).toHaveBeenCalledWith(expect.objectContaining({
      txid: TXID_CONF,
      calendar: 'alice',
      merkleRoot: REAL_ROOT_CONF,     // the tx's OWN OP_RETURN root, not the calendar tip
      blockheight: 948192,
      fee: 159,           // normalised (positive)
      feerate: '0.68',
    }));
    expect(repoMock.upsertPending).not.toHaveBeenCalled();
    expect(ordpoolOtsTxidSet.has(TXID_CONF)).toBe(true);
    const alice = results.find(r => r.calendar === 'alice')!;
    expect(alice.newConfirmed).toBe(1);
    expect(alice.newPending).toBe(0);
  });

  it('records most_recent_tx as a pending row', async () => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { tip: TIP, transactions: [], most_recent_tx: TXID_PENDING },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
      [electrsTxUrl(TXID_PENDING)]: calendarCommitTx(TXID_PENDING, REAL_ROOT_PENDING),
    }));

    const results = await ordpoolOtsPoller.tick();

    expect(repoMock.upsertPending).toHaveBeenCalledTimes(1);
    expect(repoMock.upsertPending).toHaveBeenCalledWith({
      txid: TXID_PENDING, calendar: 'alice', merkleRoot: REAL_ROOT_PENDING,
    });
    expect(ordpoolOtsTxidSet.has(TXID_PENDING)).toBe(true);
    const alice = results.find(r => r.calendar === 'alice')!;
    expect(alice.newPending).toBe(1);
  });

  it('upgrades a pending row to confirmed when it appears in transactions[]', async () => {
    // Seed: tx is in the set as pending (confirmedAt null).
    ordpoolOtsTxidSet.add(TXID_PENDING);
    repoMock.getByTxid.mockResolvedValueOnce({
      txid: TXID_PENDING,
      calendar: 'alice',
      merkleRoot: TIP,
      firstSeenAt: new Date(),
      confirmedAt: null,
      blockhash: null,
      blockheight: null,
      blocktime: null,
      fee: null,
      feerate: null,
    });

    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: {
        tip: TIP,
        transactions: [{
          txid: TXID_PENDING,
          confirmations: 1,
          blockhash: '1'.repeat(64),
          blockheight: 948300,
          blocktime: 1778200000,
          fee: -212,
          feerate: '0.91',
        }],
        most_recent_tx: 'None',
      },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
      // the upgrade reads the tx's fee from electrs too
      [electrsTxUrl(TXID_PENDING)]: calendarCommitTx(TXID_PENDING, REAL_ROOT_PENDING, 212, 935, { ...ELECTRS_BLOCK, block_height: 948300 }),
    }));

    const results = await ordpoolOtsPoller.tick();

    expect(repoMock.upsertConfirmed).toHaveBeenCalledTimes(1);
    expect(repoMock.upsertConfirmed).toHaveBeenCalledWith(expect.objectContaining({
      txid: TXID_PENDING,
      blockheight: 948300,
      fee: 212,
    }));
    const alice = results.find(r => r.calendar === 'alice')!;
    expect(alice.upgraded).toBe(1);
    expect(alice.newConfirmed).toBe(0);
    expect(alice.newPending).toBe(0);
  });

  it('most_recent_tx that is already in the set is a no-op', async () => {
    ordpoolOtsTxidSet.add(TXID_PENDING);
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { tip: TIP, transactions: [], most_recent_tx: TXID_PENDING },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
    }));

    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertPending).not.toHaveBeenCalled();
  });

  it('most_recent_tx === "None" is a no-op', async () => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { tip: TIP, transactions: [], most_recent_tx: 'None' },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
    }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertPending).not.toHaveBeenCalled();
  });

  it('previously-seen confirmed txid in transactions[] is a no-op', async () => {
    ordpoolOtsTxidSet.add(TXID_CONF);
    repoMock.getByTxid.mockResolvedValueOnce({
      txid: TXID_CONF,
      calendar: 'alice',
      merkleRoot: TIP,
      firstSeenAt: new Date(),
      confirmedAt: new Date(),    // already confirmed
      blockhash: '0'.repeat(64),
      blockheight: 948192,
      blocktime: 1778100000,
      fee: 159,
      feerate: '0.68',
    });

    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: {
        tip: TIP,
        transactions: [{
          txid: TXID_CONF,
          confirmations: 100,
          blockhash: '0'.repeat(64),
          blockheight: 948192,
          blocktime: 1778100000,
          fee: -159,
          feerate: '0.68',
        }],
        most_recent_tx: 'None',
      },
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
    }));

    await ordpoolOtsPoller.tick();
    // No write: existing row is already confirmed, no upgrade needed.
    expect(repoMock.upsertConfirmed).not.toHaveBeenCalled();
    expect(repoMock.upsertPending).not.toHaveBeenCalled();
  });

  it('HTTP error on one calendar does not poison the others', async () => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { status: 500 } as any,
      [BOB.url]: {
        tip: TIP,
        transactions: [{
          txid: TXID_OTHER,
          confirmations: 5,
          blockhash: '2'.repeat(64),
          blockheight: 948500,
          blocktime: 1778200000,
          fee: -75,
          feerate: '0.32',
        }],
        most_recent_tx: 'None',
      },
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: emptyResponse(),
      [electrsTxUrl(TXID_OTHER)]: calendarCommitTx(TXID_OTHER, REAL_ROOT_CONF, 75, 935),
    }));

    const results = await ordpoolOtsPoller.tick();
    const alice = results.find(r => r.calendar === 'alice')!;
    const bob = results.find(r => r.calendar === 'bob')!;
    expect(alice.ok).toBe(false);
    expect(alice.errorMessage).toMatch(/HTTP 500/);
    expect(bob.ok).toBe(true);
    expect(bob.newConfirmed).toBe(1);
    expect(repoMock.upsertConfirmed).toHaveBeenCalledTimes(1);
    expect(repoMock.upsertConfirmed).toHaveBeenCalledWith(expect.objectContaining({ calendar: 'bob' }));
  });

  // Mapping OTSAPI-06b: the calendar names the tx, electrs says which block it is in.
  it.each([
    ['another block', { blockheight: 123, blockhash: 'f'.repeat(64), blocktime: 1231006505 }],
    ['no block', {}],
  ])('records the block electrs names when the calendar names %s', async (_name, named) => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { transactions: [{ txid: TXID_CONF, confirmations: 1, fee: -1, ...named }], most_recent_tx: 'None' },
      [BOB.url]: emptyResponse(), [FINNEY.url]: emptyResponse(), [CATALLAXY.url]: emptyResponse(),
      [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF),
    }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertConfirmed.mock.calls).toEqual([[{
      txid: TXID_CONF, calendar: 'alice', merkleRoot: REAL_ROOT_CONF, fee: 159, feerate: '0.68',
      blockhash: ELECTRS_BLOCK.block_hash, blockheight: ELECTRS_BLOCK.block_height, blocktime: ELECTRS_BLOCK.block_time,
    }]]);
  });

  it('records a tx as confirmed once electrs has it in a block', async () => {
    const calendar = { transactions: [{ txid: TXID_CONF, confirmations: 1, blockheight: 1, blockhash: 'f'.repeat(64), blocktime: 2, fee: -1 }], most_recent_tx: 'None' };
    const base = { [ALICE.url]: calendar, [BOB.url]: emptyResponse(), [FINNEY.url]: emptyResponse(), [CATALLAXY.url]: emptyResponse() };
    ordpoolOtsPoller.setFetch(stubFetch({ ...base, [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF, 159, 935, { ...ELECTRS_BLOCK, confirmed: false }) }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertConfirmed).not.toHaveBeenCalled();
    expect(ordpoolOtsTxidSet.has(TXID_CONF)).toBe(false);
    ordpoolOtsPoller.setFetch(stubFetch({ ...base, [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF) }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertConfirmed).toHaveBeenCalledTimes(1);
  });

  describe('the calendars are independent', () => {
    const good = (txid: string): CalendarResponse => ({ transactions: [{ txid, confirmations: 1, fee: -1 }], most_recent_tx: 'None' });
    const raw = (first: string): typeof fetch => (async (input: string) => {
      if (input === ALICE.url) { return new Response(first); }
      return stubFetch({
        [BOB.url]: good(TXID_OTHER), [FINNEY.url]: emptyResponse(), [CATALLAXY.url]: emptyResponse(),
        [electrsTxUrl(TXID_OTHER)]: calendarCommitTx(TXID_OTHER, REAL_ROOT_CONF),
        [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF),
      })(input);
    }) as any;

    it.each([
      ['null', false], ['[]', false], ['"text"', false], ['{"transactions":{"length":1}}', false],
      ['{"transactions":[null,{},{"txid":7},{"txid":"../blocks"}],"most_recent_tx":["x"]}', true],
    ])('the others are read when the first answers %s', async (body, ok) => {
      ordpoolOtsPoller.setFetch(raw(body));
      const results = await ordpoolOtsPoller.tick();
      expect(results.map((r) => r.ok)).toEqual([ok, true, true, true]);
      expect([results[0].totalSeen, results[0].errorMessage]).toEqual([0, ok ? undefined : 'not the JSON of a calendar']);
      expect(repoMock.upsertConfirmed.mock.calls.map(([row]) => row.txid)).toEqual([TXID_OTHER]);
      expect(repoMock.getConfirmedZeroFeeRows).toHaveBeenCalledTimes(1);
    });

    it('an entry the database refuses is reported and leaves the next ones alone', async () => {
      repoMock.upsertConfirmed.mockRejectedValueOnce(new Error('refused'));
      ordpoolOtsPoller.setFetch(raw(JSON.stringify(good(TXID_CONF))));
      const results = await ordpoolOtsPoller.tick();
      expect(results.map((r) => r.newConfirmed)).toEqual([0, 1, 0, 0]);
      expect(ordpoolOtsTxidSet.has(TXID_CONF)).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(`OTS poll alice: ${TXID_CONF} not recorded: refused`, 'Ordpool');
    });

    it('one tick looks up at most 500 transactions of a calendar', async () => {
      const many = Array.from({ length: 501 }, (_, i) => ({ txid: i.toString(16).padStart(64, '0') }));
      let lookups = 0;
      ordpoolOtsPoller.setFetch((async (input: string) => {
        if (input.startsWith(ELECTRS_BASE)) { lookups++; return new Response('', { status: 404 }); }
        return new Response(JSON.stringify(input === ALICE.url ? { transactions: many } : emptyResponse()));
      }) as any);
      await ordpoolOtsPoller.tick();
      expect(lookups).toBe(500);
    });
  });

  it('overlapping ticks: second tick is a no-op while the first runs', async () => {
    let resolveFirst!: (v: CalendarResponse) => void;
    const slow = new Promise<CalendarResponse>(r => { resolveFirst = r; });
    ordpoolOtsPoller.setFetch((async (url: string) => {
      if (url === ALICE.url) {
        const body = await slow;
        return new Response(JSON.stringify(body));
      }
      return new Response(JSON.stringify(emptyResponse()));
    }) as any);

    const first = ordpoolOtsPoller.tick();
    const second = await ordpoolOtsPoller.tick(); // should return [] because inFlight
    expect(second).toEqual([]);

    resolveFirst(emptyResponse());
    await first;
  });

  // Mapping OTSAPI-06: catallaxy's JSON reports fee 0 for txs that paid a real
  // fee (live 161a45be..6c3a: calendar 0, electrs 182 sats over 609 WU).
  it('OTSAPI-06b: takes fee and fee rate from the tx itself, not from the calendar JSON', async () => {
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: emptyResponse(),
      [BOB.url]: emptyResponse(),
      [FINNEY.url]: emptyResponse(),
      [CATALLAXY.url]: {
        tip: TIP,
        transactions: [{
          txid: TXID_CONF, confirmations: 3,
          blockhash: '0'.repeat(64), blockheight: 948192, blocktime: 1778100000,
          fee: 0, feerate: '0.00',
        }],
        most_recent_tx: 'None',
      },
      [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF, 182, 609),
    }));

    await ordpoolOtsPoller.tick();

    expect(repoMock.upsertConfirmed).toHaveBeenCalledWith(expect.objectContaining({
      txid: TXID_CONF, calendar: 'catallaxy', fee: 182, feerate: '1.20',
    }));
  });

  // Mapping OTSAPI-05: no stand-in root or fee is ever written; the tx is
  // recorded on a later poll once electrs answers.
  it('skips a tx electrs cannot give and records it on the next poll', async () => {
    const calendarBody = {
      tip: TIP,
      transactions: [{
        txid: TXID_CONF, confirmations: 3,
        blockhash: '0'.repeat(64), blockheight: 948192, blocktime: 1778100000,
        fee: -159, feerate: '0.68',
      }],
      most_recent_tx: 'None',
    };
    const base = { [ALICE.url]: calendarBody, [BOB.url]: emptyResponse(), [FINNEY.url]: emptyResponse(), [CATALLAXY.url]: emptyResponse() };

    ordpoolOtsPoller.setFetch(stubFetch({ ...base, [electrsTxUrl(TXID_CONF)]: { status: 500 } }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertConfirmed).not.toHaveBeenCalled();
    expect(ordpoolOtsTxidSet.has(TXID_CONF)).toBe(false);

    ordpoolOtsPoller.setFetch(stubFetch({ ...base, [electrsTxUrl(TXID_CONF)]: calendarCommitTx(TXID_CONF, REAL_ROOT_CONF) }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertConfirmed).toHaveBeenCalledWith(expect.objectContaining({ txid: TXID_CONF, merkleRoot: REAL_ROOT_CONF, fee: 159 }));
  });

  // Mapping OTSAPI-05: a commit whose change would be dust has only the
  // OP_RETURN output (stamper.py:257-264); its root is still its own.
  it('reads the root of a commit without a change output', async () => {
    const oneOutput = { txid: TXID_PENDING, status: { confirmed: false }, fee: 300, weight: 600, vin: [{ txid: 'prev'.padEnd(64, '0') }], vout: [{ value: 0, scriptpubkey: '6a20' + REAL_ROOT_PENDING }] };
    ordpoolOtsPoller.setFetch(stubFetch({
      [ALICE.url]: { tip: TIP, transactions: [], most_recent_tx: TXID_PENDING },
      [BOB.url]: emptyResponse(), [FINNEY.url]: emptyResponse(), [CATALLAXY.url]: emptyResponse(),
      [electrsTxUrl(TXID_PENDING)]: oneOutput,
    }));
    await ordpoolOtsPoller.tick();
    expect(repoMock.upsertPending).toHaveBeenCalledWith({ txid: TXID_PENDING, calendar: 'alice', merkleRoot: REAL_ROOT_PENDING });
  });

  // Maintainer decision on B-55: rows stored with fee 0 are reread from the
  // transaction by the backend itself; a row electrs cannot give is retried
  // on the next tick, never given a stand-in.
  describe('fee repair (mapping OTSAPI-06)', () => {
    const LIVE_TXID = '161a45be13beaa055378bd5c11a384aed392b7294ff5739a8ab8c4ba89786c3a';

    beforeEach(() => {
      // jest.clearAllMocks keeps implementations; reset the two this block drives
      repoMock.getConfirmedZeroFeeRows.mockResolvedValue([]);
      repoMock.repairFee.mockResolvedValue(true);
    });

    it('rereads a fee-0 row from its tx (live 161a45be..6c3a paid 182 sats over 609 WU)', async () => {
      repoMock.getConfirmedZeroFeeRows.mockResolvedValueOnce([{ blockheight: 979320, txid: LIVE_TXID }]);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(LIVE_TXID)]: calendarCommitTx(LIVE_TXID, REAL_ROOT_CONF, 182, 609) }));

      await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 1, skipped: 0 });
      expect(repoMock.repairFee).toHaveBeenCalledWith(LIVE_TXID, 182, '1.20');
    });

    it('skips a row electrs cannot give and repairs it on a later run', async () => {
      repoMock.getConfirmedZeroFeeRows.mockResolvedValue([{ blockheight: 979320, txid: LIVE_TXID }]);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(LIVE_TXID)]: { status: 500 } }));
      await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 0, skipped: 1 });
      expect(repoMock.repairFee).not.toHaveBeenCalled();

      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(LIVE_TXID)]: calendarCommitTx(LIVE_TXID, REAL_ROOT_CONF, 182, 609) }));
      await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 1, skipped: 0 });
    });

    it('never counts or writes a fee of 0: a commit electrs reports with fee 0 is skipped', async () => {
      const ZERO = 'ee'.repeat(32);
      repoMock.getConfirmedZeroFeeRows.mockResolvedValueOnce([{ blockheight: 979000, txid: ZERO }]);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(ZERO)]: calendarCommitTx(ZERO, REAL_ROOT_CONF, 0, 609) }));

      await expect(ordpoolOtsPoller.repairZeroFees()).resolves.toEqual({ repaired: 0, skipped: 1 });
      expect(repoMock.repairFee).not.toHaveBeenCalled();
      // the log names the first skipped row, so a commit electrs reports with fee 0 shows up
      expect(logger.info).toHaveBeenCalledWith(`OTS fee repair: repaired 0, skipped 1 (first skipped ${ZERO})`, 'Ordpool');
    });

    it('walks on past rows it cannot repair, and starts over after the newest', async () => {
      const A = { blockheight: 100, txid: 'aa'.repeat(32) };
      const B = { blockheight: 101, txid: 'bb'.repeat(32) };
      const C = { blockheight: 102, txid: 'cc'.repeat(32) };
      repoMock.getConfirmedZeroFeeRows
        .mockResolvedValueOnce([A, B])   // full batch: electrs cannot give either
        .mockResolvedValueOnce([C])      // the rest, after B
        .mockResolvedValueOnce([A, B]);  // next round from the oldest again
      ordpoolOtsPoller.setFetch(stubFetch({
        [electrsTxUrl(A.txid)]: { status: 500 },
        [electrsTxUrl(B.txid)]: { status: 500 },
        [electrsTxUrl(C.txid)]: calendarCommitTx(C.txid, REAL_ROOT_CONF, 182, 609),
      }));

      await expect(ordpoolOtsPoller.repairZeroFees(2)).resolves.toEqual({ repaired: 0, skipped: 2 });
      await expect(ordpoolOtsPoller.repairZeroFees(2)).resolves.toEqual({ repaired: 1, skipped: 0 });
      await ordpoolOtsPoller.repairZeroFees(2);

      expect(repoMock.getConfirmedZeroFeeRows.mock.calls).toEqual([[2, undefined], [2, B], [2, undefined]]);
      expect(repoMock.repairFee).toHaveBeenCalledWith(C.txid, 182, '1.20');
    });

    it('runs on every tick', async () => {
      await ordpoolOtsPoller.tick();
      expect(repoMock.getConfirmedZeroFeeRows).toHaveBeenCalled();
    });

    it('a failing repair query never stops the poll', async () => {
      repoMock.getConfirmedZeroFeeRows.mockRejectedValueOnce(new Error('db down'));
      await expect(ordpoolOtsPoller.tick()).resolves.toHaveLength(KNOWN_CALENDARS.length);
    });
  });

  describe('rows whose block is not in our chain', () => {
    const A = 'aa'.repeat(32), B = 'bb'.repeat(32), C = 'cc'.repeat(32);
    const OLD = '0d'.repeat(32);
    const row = (txid: string, stale = true): { txid: string; blockhash: string; stale: boolean } => ({ txid, blockhash: OLD, stale });
    const NEW_BLOCK = { blockhash: ELECTRS_BLOCK.block_hash, blockheight: ELECTRS_BLOCK.block_height, blocktime: ELECTRS_BLOCK.block_time };
    const commit = (txid: string, status?: any): any => calendarCommitTx(txid, REAL_ROOT_CONF, 159, 935, status);

    beforeEach(() => {
      repoMock.getConfirmedOutsideChain.mockReset().mockResolvedValue([]);
      repoMock.moveToBlock.mockReset().mockResolvedValue(true);
    });

    it('moves a row to the block its transaction is in, and back to unconfirmed when it is in none', async () => {
      repoMock.getConfirmedOutsideChain.mockResolvedValueOnce([row(A), row(B, false)]);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(A)]: commit(A), [electrsTxUrl(B)]: commit(B, { confirmed: false }) }));
      await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 1, unconfirmed: 1 });
      expect(repoMock.moveToBlock.mock.calls).toEqual([[A, OLD, NEW_BLOCK], [B, OLD, null]]);
    });

    it('an unknown transaction is unconfirmed only where we know the block as stale', async () => {
      repoMock.getConfirmedOutsideChain.mockResolvedValueOnce([row(A), row(B, false)]);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(A)]: { status: 404 }, [electrsTxUrl(B)]: { status: 404 } }));
      await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 1 });
      expect(repoMock.moveToBlock.mock.calls).toEqual([[A, OLD, null]]);
    });

    it.each<[string, any]>([
      ['does not answer', undefined],
      ['answers with an error', { status: 503 }],
      ['answers with another transaction', commit(B)],
      ['names the same block', commit(A, { ...ELECTRS_BLOCK, block_hash: OLD })],
      ['leaves the status out', { ...commit(A), status: undefined }],
      ['names no block for a confirmed one', commit(A, { ...ELECTRS_BLOCK, block_hash: undefined })],
    ])('a row stays as it is while electrs %s', async (_, answer) => {
      repoMock.getConfirmedOutsideChain.mockResolvedValueOnce([row(A)]);
      ordpoolOtsPoller.setFetch(stubFetch(answer ? { [electrsTxUrl(A)]: answer } : {}));
      await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 0 });
      expect(repoMock.moveToBlock).not.toHaveBeenCalled();
    });

    it('a row that another write has changed meanwhile is not counted', async () => {
      repoMock.getConfirmedOutsideChain.mockResolvedValueOnce([row(A)]);
      repoMock.moveToBlock.mockResolvedValueOnce(false);
      ordpoolOtsPoller.setFetch(stubFetch({ [electrsTxUrl(A)]: commit(A) }));
      await expect(ordpoolOtsPoller.repairBlocks()).resolves.toEqual({ moved: 0, unconfirmed: 0 });
    });

    it('walks on in batches and starts over after the last one', async () => {
      repoMock.getConfirmedOutsideChain.mockResolvedValueOnce([row(A), row(B)]).mockResolvedValueOnce([row(C)]);
      ordpoolOtsPoller.setFetch(stubFetch({}));
      for (let i = 0; i < 3; i++) { await ordpoolOtsPoller.repairBlocks(2); }
      expect(repoMock.getConfirmedOutsideChain.mock.calls).toEqual([[2, ''], [2, B], [2, '']]);
    });

    it('runs on every sixth tick, and a failure never stops the poll', async () => {
      repoMock.getConfirmedOutsideChain.mockRejectedValue(new Error('db down'));
      for (let i = 0; i < 12; i++) {
        await expect(ordpoolOtsPoller.tick()).resolves.toHaveLength(KNOWN_CALENDARS.length);
      }
      expect(repoMock.getConfirmedOutsideChain).toHaveBeenCalledTimes(2);
    });
  });
});
