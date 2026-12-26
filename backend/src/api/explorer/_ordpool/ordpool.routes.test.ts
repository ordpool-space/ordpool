import { Request, Response } from 'express';
import { getFirstInscriptionHeight } from 'ordpool-parser';

import blocks from '../../blocks';
import OrdpoolMissingStats from '../../ordpool-missing-stats';
import ordpoolBlocksRepository from '../../../repositories/OrdpoolBlocksRepository';
import ordpoolSkippedBlocksRepository from '../../../repositories/OrdpoolSkippedBlocksRepository';
import generalOrdpoolRoutes from './ordpool.routes';
import bitcoinApi from '../../bitcoin/bitcoin-api-factory';
import logger from '../../../logger';
import { logTxSize } from 'ordpool-parser';

// Factory mocks short-circuit the module-load chain so the suite boots
// without a real mempool-config.json. Auto-mocks would still load each
// module's source to discover its shape, and that load reads config at
// the top of database.ts / bitcoin-client.ts. Factory mocks bypass that.
jest.mock('../../blocks', () => ({
  __esModule: true,
  default: { getCurrentBlockHeight: jest.fn(), getBlocks: jest.fn(), $getStrippedBlockTransactions: jest.fn() },
}));
jest.mock('../../ordpool-missing-stats', () => ({
  __esModule: true,
  default: { getLastSuccessAt: jest.fn(), getBlocksPerMinute: jest.fn() },
}));
jest.mock('../../ordpool-alkanes-metadata', () => ({
  __esModule: true,
  default: { $getAlkaneMetadata: jest.fn() },
}));
jest.mock('../../bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: { $getBlockHash: jest.fn() },
}));
jest.mock('../../../repositories/OrdpoolBlocksRepository', () => ({
  __esModule: true,
  default: { getMaxStatsHeight: jest.fn(), getPendingStatsCount: jest.fn() },
}));
jest.mock('../../../repositories/OrdpoolSkippedBlocksRepository', () => ({
  __esModule: true,
  default: { getSkippedCount: jest.fn(), getSkippedHeights: jest.fn() },
}));
jest.mock('../../../repositories/OrdpoolOtsRepository', () => ({
  __esModule: true,
  default: {
    getByTxid: jest.fn(),
    getRecent: jest.fn(),
    getCalendarStats: jest.fn(),
    getByBlockheight: jest.fn(),
  },
}));
jest.mock('../../ordpool-ots-txid-set', () => ({
  __esModule: true,
  default: {
    has: jest.fn(),
  },
}));
jest.mock('./ordpool-inscriptions.api', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-stamps.api', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-atomicals.api', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-statistics.api', () => ({ __esModule: true, default: {} }));
// ordpool-parser is left unmocked: getFirstInscriptionHeight is a pure
// constant lookup with no side effects, so we exercise the real one.
jest.mock('../../../config', () => ({
  __esModule: true,
  default: {
    MEMPOOL: { NETWORK: 'mainnet', API_URL_PREFIX: '/api/v1/' },
  },
}));

function makeRes() {
  const res: Partial<Response> = {};
  res.setHeader = jest.fn();
  res.status = jest.fn().mockImplementation(() => res);
  res.json = jest.fn().mockImplementation(() => res);
  res.send = jest.fn().mockImplementation(() => res);
  res.end = jest.fn().mockImplementation(() => res) as any;
  return res as Response;
}

async function call$getIndexerProgress() {
  const res = makeRes();
  await generalOrdpoolRoutes.$getIndexerProgress({} as Request, res);
  return res as Response & { status: jest.Mock; json: jest.Mock; setHeader: jest.Mock };
}

function jsonBody(res: Response): any {
  return (res.json as jest.Mock).mock.calls[0][0];
}

describe('$getIndexerProgress route handler', () => {

  beforeEach(() => {
    jest.resetAllMocks();
    // Sane defaults — each test overrides what it cares about.
    (ordpoolSkippedBlocksRepository.getSkippedCount as jest.Mock).mockResolvedValue(0);
    (ordpoolSkippedBlocksRepository.getSkippedHeights as jest.Mock).mockResolvedValue([]);
    (ordpoolBlocksRepository.getMaxStatsHeight as jest.Mock).mockResolvedValue(948000);
    (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(0);
    (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(null);
    (OrdpoolMissingStats.getBlocksPerMinute as jest.Mock).mockReturnValue(null);
    (blocks.getCurrentBlockHeight as jest.Mock).mockReturnValue(948000);
  });

  describe('caughtUp short-circuit (regression for the heartbeat-thrash bug)', () => {

    it('returns 200 ok:true when pendingCount is 0 and lastSuccessAt is null', async () => {
      // Post-process-restart steady state: no batches have run yet, so
      // lastSuccessAt is null. With nothing pending the indexer is fine.
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(0);
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(null);

      const res = await call$getIndexerProgress();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(jsonBody(res).ok).toBe(true);
      expect(jsonBody(res).pendingCount).toBe(0);
      expect(jsonBody(res).lastSuccessAt).toBe(null);
      expect(jsonBody(res).lagMinutes).toBe(null);
    });

    it('returns 200 ok:true when pendingCount is 0 even if lastSuccessAt is hours stale', async () => {
      // The exact failure mode that fired Healthchecks alerts: backfill
      // drained, lastSuccessAt froze in time (the live-block path doesn't
      // touch it), and ~30 min later the route flipped to 503.
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(0);
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(oneHourAgo);

      const res = await call$getIndexerProgress();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(jsonBody(res).ok).toBe(true);
    });
  });

  describe('lag-based freshness when work is pending', () => {

    it('returns 503 ok:false when pendingCount > 0 and lastSuccessAt is null', async () => {
      // Process just restarted with backfill still pending: must not appear
      // healthy because the missing-stats indexer hasn't proven liveness yet.
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(100);
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(null);

      const res = await call$getIndexerProgress();

      expect(res.status).toHaveBeenCalledWith(503);
      expect(jsonBody(res).ok).toBe(false);
    });

    it('returns 200 ok:true when pendingCount > 0 and lastSuccessAt is within MAX_LAG_MINUTES', async () => {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(100);
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(fiveMinutesAgo);

      const res = await call$getIndexerProgress();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(jsonBody(res).ok).toBe(true);
      expect(jsonBody(res).lagMinutes).toBe(5);
    });

    it('returns 503 ok:false when pendingCount > 0 and lastSuccessAt is past MAX_LAG_MINUTES', async () => {
      // The original poison-block alert scenario: indexer wedged on a single
      // block, no batches succeeding, work still pending -> alert fires.
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(100);
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(oneHourAgo);

      const res = await call$getIndexerProgress();

      expect(res.status).toHaveBeenCalledWith(503);
      expect(jsonBody(res).ok).toBe(false);
      expect(jsonBody(res).lagMinutes).toBe(60);
    });

    it('treats the MAX_LAG_MINUTES boundary as inclusive (200 at exactly the limit)', async () => {
      // Route uses lagMs <= MAX_LAG_MINUTES * 60_000. Freeze the clock so the
      // last-success timestamp lands EXACTLY on the limit -- with a real clock
      // the few-ms drift between this setup and the route's Date.now() pushes
      // lag past the limit, so a "one second under" input tested nothing about
      // the inclusive (<=) boundary a regression to < would break.
      const now = 1_700_000_000_000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const exactlyAtLimit = new Date(now - 30 * 60 * 1000); // lagMs === limit
        (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(100);
        (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(exactlyAtLimit);

        const res = await call$getIndexerProgress();

        expect(res.status).toHaveBeenCalledWith(200);
        expect(jsonBody(res).lagMinutes).toBe(30);
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  describe('payload structure', () => {

    it('exposes every progress field with the right values', async () => {
      (ordpoolSkippedBlocksRepository.getSkippedCount as jest.Mock).mockResolvedValue(3);
      (ordpoolSkippedBlocksRepository.getSkippedHeights as jest.Mock).mockResolvedValue([810965, 811074, 811543]);
      (ordpoolBlocksRepository.getMaxStatsHeight as jest.Mock).mockResolvedValue(948276);
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(56261);
      (OrdpoolMissingStats.getBlocksPerMinute as jest.Mock).mockReturnValue(343.18);
      (blocks.getCurrentBlockHeight as jest.Mock).mockReturnValue(948280);

      const res = await call$getIndexerProgress();
      const body = jsonBody(res);

      expect(body.skippedCount).toBe(3);
      expect(body.skippedHeights).toEqual([810965, 811074, 811543]);
      expect(body.frontierHeight).toBe(948276);
      expect(body.tipHeight).toBe(948280);
      expect(body.pendingCount).toBe(56261);
      expect(body.blocksPerMinute).toBe(343.18);
      expect(body.maxLagMinutes).toBe(30);
      expect(body.firstStatsHeight).toBe(getFirstInscriptionHeight('mainnet'));
    });

    it('serialises lastSuccessAt as an ISO 8601 string', async () => {
      const t = new Date('2026-05-07T06:00:00.000Z');
      (OrdpoolMissingStats.getLastSuccessAt as jest.Mock).mockReturnValue(t);
      (ordpoolBlocksRepository.getPendingStatsCount as jest.Mock).mockResolvedValue(100);

      const res = await call$getIndexerProgress();

      expect(jsonBody(res).lastSuccessAt).toBe('2026-05-07T06:00:00.000Z');
    });

    it('sets Cache-Control: no-store so heartbeat polls always observe live state', async () => {
      const res = await call$getIndexerProgress();
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    });
  });
});

// Mock the calendars config so we know exactly which hostnames are
// whitelisted. The real config reads a JSON file; for tests we just
// declare two hosts and assert that anything else 400s.
jest.mock('./ots-calendars-config', () => ({
  __esModule: true,
  getOtsCalendars: jest.fn(),
  getOtsCalendarHosts: jest.fn(() => new Set([
    'alice.btc.calendar.opentimestamps.org',
    'bob.btc.calendar.opentimestamps.org',
  ])),
}));

describe('$proxyOtsUpgrade route handler', () => {

  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    const cfg = require('./ots-calendars-config');
    (cfg.getOtsCalendarHosts as jest.Mock).mockReturnValue(new Set(['alice.btc.calendar.opentimestamps.org']));
    fetchSpy = jest.spyOn(globalThis, 'fetch' as any);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  async function upgrade(upstream: { status: number; body: string }) {
    fetchSpy.mockResolvedValueOnce(new globalThis.Response(upstream.body, { status: upstream.status }));
    const res = makeRes();
    await generalOrdpoolRoutes.$proxyOtsUpgrade(
      { params: { calendar: 'alice.btc.calendar.opentimestamps.org', hash: 'ab'.repeat(32) } } as unknown as Request, res);
    return res as Response & { status: jest.Mock; setHeader: jest.Mock; end: jest.Mock };
  }

  it('sends the bytes of a 200 answer on, and no cache may keep them', async () => {
    const res = await upgrade({ status: 200, body: 'any bytes' });
    expect(fetchSpy).toHaveBeenCalledWith(`https://alice.btc.calendar.opentimestamps.org/timestamp/${'ab'.repeat(32)}`, expect.anything());
    expect(res.setHeader.mock.calls).toEqual([
      ['Cache-Control', 'no-store'],
      ['Content-Type', 'application/vnd.opentimestamps.v1'],
    ]);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.end).toHaveBeenCalledWith(Buffer.from('any bytes'));
  });

  it.each([
    ['Not found', '{"status":"not-found"}'],
    ['Pending confirmation in Bitcoin blockchain', '{"status":"pending"}'],
  ])('a 404 with "%s" becomes %s, cacheable for a minute', async (body, json) => {
    const res = await upgrade({ status: 404, body });
    expect(res.setHeader.mock.calls).toEqual([
      ['Cache-Control', 'public, max-age=60'],
      ['Content-Type', 'application/json'],
    ]);
    expect(res.end).toHaveBeenCalledWith(json);
  });
});

describe('$proxyOtsDigest route handler (privacy shield for stamp submissions)', () => {

  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    // Re-arm the calendar-host whitelist because resetAllMocks clears it.
    const cfg = require('./ots-calendars-config');
    (cfg.getOtsCalendarHosts as jest.Mock).mockReturnValue(new Set([
      'alice.btc.calendar.opentimestamps.org',
      'bob.btc.calendar.opentimestamps.org',
    ]));
    fetchSpy = jest.spyOn(globalThis, 'fetch' as any);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  async function call$proxyOtsDigest(calendar: string, body: any) {
    const res = makeRes();
    await generalOrdpoolRoutes.$proxyOtsDigest(
      { params: { calendar }, body } as unknown as Request,
      res,
    );
    return res as Response & { status: jest.Mock; setHeader: jest.Mock; send: jest.Mock; end: jest.Mock };
  }

  it('forwards a 32-byte SHA-256 digest to the whitelisted calendar and returns the upstream bytes', async () => {
    const digest = Buffer.alloc(32, 0x42);
    const upstreamBody = Buffer.from([0xf0, 0x10, 0x42, 0x00, 0xff]);
    fetchSpy.mockResolvedValueOnce(new globalThis.Response(upstreamBody));

    const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', digest);

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://alice.btc.calendar.opentimestamps.org/digest',
      expect.objectContaining({ method: 'POST', body: digest }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/vnd.opentimestamps.v1');
    expect(res.end).toHaveBeenCalledWith(upstreamBody);
    expect(res.send).not.toHaveBeenCalled();
  });

  it('identifies itself to the calendar with a friendly User-Agent (URL + contact invitation)', async () => {
    // The default Node fetch User-Agent reads as anonymous bot traffic;
    // an identifying UA gives calendar operators a path to reach us
    // before they reach for the block button.
    fetchSpy.mockResolvedValueOnce(new globalThis.Response(''));

    await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', Buffer.alloc(32, 0));

    const [, init] = fetchSpy.mock.calls[0];
    const ua = (init?.headers as Record<string, string>)?.['User-Agent'];
    // Domain identifier (lower-case ordpool.space), URL to the page that
    // explains what we do, and a contact invitation.
    expect(ua).toMatch(/\bordpool\.space proxy\b/);
    expect(ua).toMatch(/https:\/\/ordpool\.space\/open-timestamps/);
    expect(ua).toMatch(/contact us/i);
  });

  it('rejects an unknown calendar host with 400 (so this cannot be used as an open POST relay)', async () => {
    const res = await call$proxyOtsDigest('evil.example.org', Buffer.alloc(32, 0));

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('unknown calendar');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an empty body', async () => {
    const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', Buffer.alloc(0));

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('invalid digest body');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects oversize bodies (cap 256 bytes, real OTS digests are 32)', async () => {
    const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', Buffer.alloc(1024, 0));

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('invalid digest body');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects non-Buffer bodies (middleware bypass guard)', async () => {
    // If express.raw didn't run (or was bypassed), req.body might be the
    // body-parser default of {} or undefined. The handler must refuse to
    // forward in that case rather than POSTing nonsense to the calendar.
    const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', { not: 'a buffer' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('invalid digest body');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps a non-200 upstream response to 502', async () => {
    fetchSpy.mockResolvedValueOnce(new globalThis.Response('', { status: 503 }));

    const res = await call$proxyOtsDigest('bob.btc.calendar.opentimestamps.org', Buffer.alloc(32, 0));

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.send).toHaveBeenCalledWith('upstream returned 503');
  });

  it('sends on an answer of up to 64 KiB', async () => {
    for (const [size, status] of [[64 * 1024, 200], [64 * 1024 + 1, 502]]) {
      fetchSpy.mockResolvedValueOnce(new globalThis.Response(Buffer.alloc(size)));
      const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', Buffer.alloc(32, 0));
      expect(res.status).toHaveBeenCalledWith(status);
    }
  });

  it('maps a thrown fetch (network failure / abort) to 502', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('network down'));

    const res = await call$proxyOtsDigest('alice.btc.calendar.opentimestamps.org', Buffer.alloc(32, 0));

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.send).toHaveBeenCalledWith('upstream error');
  });
});


/**
 * The bitmap endpoint separates what the chain says from what we could not
 * find out. A block past the tip is a fact (200 null); a tip we do not know
 * yet, or an RPC call that failed, is our own failure and answers 503, so
 * the frontend retries instead of telling the reader the block has no
 * transactions.
 */
describe('$getBitmap route handler', () => {
  const call = async (height: string) => {
    const res = makeRes();
    await generalOrdpoolRoutes.$getBitmap({ params: { height } } as unknown as Request, res);
    return res as Response & { status: jest.Mock; json: jest.Mock; send: jest.Mock; setHeader: jest.Mock };
  };
  // `newest` is the height of the newest block the backend has processed,
  // or null when it has processed none yet.
  const tip = (h: number, newest: number | null = h) => {
    (blocks.getCurrentBlockHeight as jest.Mock).mockReturnValue(h);
    (blocks.getBlocks as jest.Mock).mockReturnValue(newest === null ? [] : [{ height: newest }]);
  };
  const getBlockHash = bitcoinApi.$getBlockHash as unknown as jest.Mock;
  const getTxs = blocks.$getStrippedBlockTransactions as unknown as jest.Mock;

  let errLog: jest.SpyInstance;
  let warnLog: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    errLog = jest.spyOn(logger, 'err').mockImplementation(() => undefined);
    warnLog = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    errLog.mockRestore();
    warnLog.mockRestore();
  });

  it('reads a mined block and caches it for good once it is six deep', async () => {
    tip(900_000);
    getBlockHash.mockResolvedValue('abc');
    getTxs.mockResolvedValue([{ value: 5_000_000_000 }, { value: 546 }]);

    const res = await call('840000');

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ height: 840_000, hash: 'abc', sizes: [logTxSize(5_000_000_000), logTxSize(546)] });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=31536000, immutable');
  });

  it('answers null for a block past the tip: that is a fact about the chain', async () => {
    tip(900_000);

    const res = await call('900001');

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(null);
    expect(getBlockHash).not.toHaveBeenCalled();
  });

  it('answers 503 while the tip is not known, instead of calling every block unmined', async () => {
    // Right after a restart the tip reads 0 and no block has been processed.
    tip(0, null);

    const res = await call('840000');

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).not.toHaveBeenCalled();
  });

  it('answers 503 while a disk-cached block is loaded but the tip is still unset', async () => {
    tip(0, 899_990);

    const res = await call('840000');

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).not.toHaveBeenCalled();
  });

  it('reads block 0 on a chain whose tip is the genesis block (fresh regtest)', async () => {
    tip(0, 0);
    getBlockHash.mockResolvedValue('genesis');
    getTxs.mockResolvedValue([{ value: 5_000_000_000 }]);

    const res = await call('0');

    expect(getBlockHash).toHaveBeenCalledWith(0);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ height: 0, hash: 'genesis', sizes: [logTxSize(5_000_000_000)] });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=60');
  });

  it('answers 503 when the RPC call fails, and logs height and cause once at warn level', async () => {
    tip(900_000);
    getBlockHash.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:8332'));

    const res = await call('840000');

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(warnLog).toHaveBeenCalledWith('/bitmap/840000 unavailable: connect ECONNREFUSED 127.0.0.1:8332', 'Ordpool');
    expect(errLog).not.toHaveBeenCalled();
  });

  it('rejects a height that is not a non-negative integer with 400', async () => {
    const res = await call('abc');

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});

describe('$proxyOtsUpgrade route handler (mapping OTSAPI-01, X-14)', () => {

  let fetchSpy: jest.SpyInstance;
  const HASH = 'ab'.repeat(32);

  beforeEach(() => {
    jest.resetAllMocks();
    const cfg = require('./ots-calendars-config');
    (cfg.getOtsCalendarHosts as jest.Mock).mockReturnValue(new Set(['alice.btc.calendar.opentimestamps.org']));
    fetchSpy = jest.spyOn(globalThis, 'fetch' as any);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  async function upgrade(upstream: { status: number; text?: string }) {
    fetchSpy.mockResolvedValueOnce(new globalThis.Response(upstream.text ?? 'abc', { status: upstream.status }));
    const res = makeRes();
    res.end = jest.fn().mockImplementation(() => res);
    await generalOrdpoolRoutes.$proxyOtsUpgrade(
      { params: { calendar: 'alice.btc.calendar.opentimestamps.org', hash: HASH } } as unknown as Request,
      res,
    );
    return res as Response & { status: jest.Mock; setHeader: jest.Mock; end: jest.Mock };
  }

  // opentimestamps-server rpc.py:158-190: 404 with the pending reason as body
  it('reports pending for a 404 that carries the pending reason', async () => {
    const res = await upgrade({ status: 404, text: 'Pending confirmation in Bitcoin blockchain' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.end).toHaveBeenCalledWith('{"status":"pending"}');
  });

  // rpc.py: 404 with body exactly "Not found" when the calendar does not hold the commitment
  it('OTSAPI-01: reports not-found for a 404 whose body is "Not found"', async () => {
    const res = await upgrade({ status: 404, text: 'Not found' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.end).toHaveBeenCalledWith('{"status":"not-found"}');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=60');
  });

  it('sends on an answer of up to 64 KiB', async () => {
    expect((await upgrade({ status: 200, text: 'a'.repeat(64 * 1024) })).status).toHaveBeenCalledWith(200);
    expect((await upgrade({ status: 200, text: 'a'.repeat(64 * 1024 + 1) })).status).toHaveBeenCalledWith(502);
  });

  it('passes an upgraded timestamp through as bytes', async () => {
    const res = await upgrade({ status: 200 });
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/vnd.opentimestamps.v1');
  });
});
