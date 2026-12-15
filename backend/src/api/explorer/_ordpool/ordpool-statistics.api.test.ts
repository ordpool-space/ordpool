import { getFirstInscriptionHeight } from 'ordpool-parser';
import OrdpoolStatisticsApi from './ordpool-statistics.api';
import DB from '../../../database';
import ordpoolStatsDaily from './ordpool-stats-daily';

jest.mock('../../../database', () => ({
  query: jest.fn(),
}));

jest.mock('../../../logger', () => ({
  err: jest.fn(),
}));

// Keep the real SQL generators; stub only the rollup service's readiness so the
// tests exercise the live path by default (isReady=false), or opt into the
// rollup path per test.
jest.mock('./ordpool-stats-daily', () => {
  const actual = jest.requireActual('./ordpool-stats-daily');
  return { ...actual, __esModule: true, default: { isReady: jest.fn(), start: jest.fn(), stop: jest.fn() } };
});

describe('OrdpoolStatisticsApi', () => {
  beforeEach(() => {
    (ordpoolStatsDaily.isReady as jest.Mock).mockResolvedValue(false);
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('getOrdpoolStatistics', () => {
    // `all` grows with the chain: its window starts at the first inscription's
    // block (ordpool-parser), never at a date written into the query.
    it('all reads from the first inscription block on, with no date bound', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[]]);
      await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', 'all', 'day');
      const sql = (DB.query as jest.Mock).mock.calls[0][0] as string;
      expect(getFirstInscriptionHeight('mainnet')).toBe(767430);
      expect(sql).toContain(`b.height >= ${getFirstInscriptionHeight('mainnet')}`);
      expect(sql).not.toMatch(/DATE_SUB|INTERVAL|\d{4}-\d{2}-\d{2}/);
    });

    it('all over the rollup reads every day, block and hour coarsened to day as for 1y', async () => {
      (ordpoolStatsDaily.isReady as jest.Mock).mockResolvedValue(true);
      for (const aggregation of ['day', 'block', 'hour'] as const) {
        (DB.query as jest.Mock).mockResolvedValueOnce([[]]);
        await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', 'all', aggregation);
      }
      for (const [sql] of (DB.query as jest.Mock).mock.calls as [string][]) {
        expect(sql).toContain('FROM ordpool_stats_daily d');
        expect(sql).toContain('WHERE TRUE');
        expect(sql).toContain('GROUP BY d.day');
        expect(sql).not.toMatch(/DATE_SUB|\d{4}-\d{2}-\d{2}/);
      }
    });

    it('should call the correct query for mints', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 5, inscriptionMints: 10 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1h', 'block');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_cat21_mint)'));
      expect(result).toEqual([{ cat21Mints: 5, inscriptionMints: 10 }]);
    });

    it('should call the correct query for new tokens', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ runeEtchings: 3, brc20Deploys: 7 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('new-tokens', '1d', 'hour');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_rune_etch)'));
      expect(result).toEqual([{ runeEtchings: 3, brc20Deploys: 7 }]);
    });

    it('should call the correct query for fees', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ feesRuneMints: 1000, feesBrc20Mints: 2000 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('fees', '1m', 'day');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.fees_rune_mints)'));
      expect(result).toEqual([{ feesRuneMints: 1000, feesBrc20Mints: 2000 }]);
    });

    it('should call the correct query for inscription sizes', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ totalEnvelopeSize: 5000 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('inscription-sizes', '6m', 'day');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.inscriptions_total_envelope_size)'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('MAX(bos.inscriptions_largest_envelope_size)'));

      expect(result).toEqual([{ totalEnvelopeSize: 5000 }]);
    });

    it('should call the correct query for protocols', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ counterparty: 60, stamp: 70, src721: 80, src101: 90 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('protocols', '1y', 'day');

      // All four protocol-family columns SUMed under their JS names
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_counterparty) AS counterparty'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_stamp) AS stamp'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_src721) AS src721'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_src101) AS src101'));

      expect(result).toEqual([{ counterparty: 60, stamp: 70, src721: 80, src101: 90 }]);
    });

    it('should call the correct query for inscription types', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ inscriptionImages: 100, inscriptionTexts: 200, inscriptionJsons: 300 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('inscription-types', '1m', 'day');

      // The three content-type bucket columns
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_inscription_image) AS inscriptionImages'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_inscription_text) AS inscriptionTexts'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(bos.amounts_inscription_json) AS inscriptionJsons'));

      expect(result).toEqual([{ inscriptionImages: 100, inscriptionTexts: 200, inscriptionJsons: 300 }]);
    });

    it('should call the satellite-total query for ots (single COUNT(*) per period)', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ minHeight: 800000, maxHeight: 800100, minTime: 1, maxTime: 2, count: 42 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('ots', '1w', 'day');

      // ordpool_stats_ots is the satellite, joined on sat.blockhash = b.hash
      // so pending rows (NULL blockhash) get filtered automatically.
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('JOIN ordpool_stats_ots sat ON sat.blockhash = b.hash'));
      // Best-chain blocks only: a stale block's rows are not a second block of that day.
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('WHERE b.stale = 0 AND b.height >='));
      // No discriminator -- single COUNT(*) per period, not per-calendar
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('COUNT(*) AS count'));
      // The same interval filter applies as on the main path
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('AND b.blockTimestamp >= DATE_SUB(NOW(), INTERVAL 1 WEEK)'));
      expect(result).toEqual([{ minHeight: 800000, maxHeight: 800100, minTime: 1, maxTime: 2, count: 42 }]);
    });

    it('should apply interval filtering', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 5, inscriptionMints: 10 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1w', 'day');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('AND b.blockTimestamp >= DATE_SUB(NOW(), INTERVAL 1 WEEK)'));
      expect(result).toEqual([{ cat21Mints: 5, inscriptionMints: 10 }]);
    });

    it('should throw an error if the query fails', async () => {
      (DB.query as jest.Mock).mockRejectedValueOnce(new Error('Query error'));

      await expect(
        OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1h', 'block')
      ).rejects.toThrow('Query error');
    });

    it('should generate a valid full SQL query', async () => {
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 5, inscriptionMints: 10 }]]);

      await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1y', 'day');

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('SELECT')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('AS cat21Mints')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('AS inscriptionMints')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM blocks b')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN ordpool_stats bos ON b.hash = bos.hash')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('AND b.height >=')
      );

      // Only best-chain blocks count: a stale block at the same height is not
      // a second block of that day.
      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE b.stale = 0 AND')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('AND b.blockTimestamp >= DATE_SUB(NOW(), INTERVAL 1 YEAR)')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('GROUP BY YEAR(b.blockTimestamp), MONTH(b.blockTimestamp), DAY(b.blockTimestamp)')
      );

      expect(DB.query).toHaveBeenCalledWith(
        expect.stringContaining('ORDER BY b.blockTimestamp DESC')
      );
    });

    it('reads the daily rollup for day aggregation once the rollup is ready', async () => {
      (ordpoolStatsDaily.isReady as jest.Mock).mockResolvedValue(true);
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 9 }]]);

      const result = await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1y', 'day');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('FROM ordpool_stats_daily d'));
      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('SUM(d.amounts_cat21_mint) AS cat21Mints'));
      expect(result).toEqual([{ cat21Mints: 9 }]);
    });

    it('coarsens block aggregation over a long interval onto the rollup', async () => {
      (ordpoolStatsDaily.isReady as jest.Mock).mockResolvedValue(true);
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 3 }]]);

      // block + 1y -> coarsened to day -> served from the rollup, not the live scan.
      await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1y', 'block');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('ordpool_stats_daily d'));
    });

    it('keeps short block/hour intervals on the live per-block query', async () => {
      (ordpoolStatsDaily.isReady as jest.Mock).mockResolvedValue(true);
      (DB.query as jest.Mock).mockResolvedValueOnce([[{ cat21Mints: 1 }]]);

      // block + 1h stays live (the rollup would lose intra-day resolution).
      await OrdpoolStatisticsApi.getOrdpoolStatistics('mints', '1h', 'block');

      expect(DB.query).toHaveBeenCalledWith(expect.stringContaining('FROM blocks b'));
    });

  // Several rows per period (one per operation or message type) must come in a
  // fixed order, or the same data gives other bytes (and another ETag) on
  // every run. Pinned live and on the rollup.
  describe('per-discriminator charts have a fixed row order', () => {
    it.each([
      ['atomical-ops', 'sat.operation', 'd.operation'],
      ['counterparty-messages', 'sat.message_type', 'd.message_type'],
    ] as const)('%s: newest period first, then by discriminator', (type, liveCol, rollupCol) => {
      const live = OrdpoolStatisticsApi.planOrdpoolStatistics(type, '24h', 'hour');
      expect(live.kind).toBe('live');
      expect(live.sql.replace(/\s+/g, ' ')).toContain(`ORDER BY MAX(b.blockTimestamp) DESC, ${liveCol}`);
      const rollup = OrdpoolStatisticsApi.planOrdpoolStatistics(type, '1y', 'day');
      expect(rollup.kind).toBe('rollup');
      expect(rollup.sql.replace(/\s+/g, ' ')).toContain(`ORDER BY minTime DESC, ${rollupCol}`);
    });
  });
  });
});
