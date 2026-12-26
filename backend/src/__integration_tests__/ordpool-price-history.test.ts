import DB from '../database';
import logger from '../logger';
import priceUpdater, { PriceHistory } from '../tasks/price-updater';
import PricesRepository from '../repositories/PricesRepository';
import { setupTestDatabase, waitForDatabase } from './test-helpers';

/** The price history of the exchanges on its way into the table `prices`, and which row is the latest one. */
const HOUR = 3600;
const NOW_HOUR = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
const ago = (hours: number): number => NOW_HOUR - hours * HOUR;

const price = (USD: number): any => ({ ...priceUpdater.getEmptyPricesObj(), USD });
const backfill = async (...feeds: PriceHistory[]): Promise<void> => {
  const updater = priceUpdater as any;
  const original = updater.feeds;
  updater.feeds = feeds.map((history, i) => ({ name: `feed ${i}`, currencies: ['USD'], $fetchRecentPrice: async () => history }));
  try { await updater.$insertMissingRecentPrices('hour'); } finally { updater.feeds = original; }
};
const stored = async (): Promise<number[][]> =>
  ((await DB.query('SELECT UNIX_TIMESTAMP(time) AS time, USD FROM prices ORDER BY time'))[0] as any[]).map((r) => [r.time, r.USD]);

describe('price history against MariaDB', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);
  beforeEach(async () => { await DB.query('DELETE FROM prices'); });
  afterAll(async () => { await DB.query('DELETE FROM prices'); });

  test('a price for an hour to come, or for a time within an hour, is not stored, whoever reports it', async () => {
    const history = { [ago(2)]: price(100), [ago(2) + 1800]: price(100), [ago(-30)]: price(100) };
    await backfill(history, history);
    expect(await stored()).toEqual([[ago(2), 100]]);
  });

  test('a price that one exchange reports is stored only if it fits the prices around it', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as any);
    await PricesRepository.$savePrices(ago(10), price(100));
    await backfill({ [ago(9)]: price(7), [ago(8)]: price(110), [ago(7)]: price(7) }, { [ago(7)]: price(120) }, { [ago(7)]: price(122) });
    expect(await stored()).toEqual([[ago(10), 100], [ago(8), 110], [ago(7), 120]]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test('the latest price is the newest one whose hour has begun', async () => {
    await PricesRepository.$savePrices(ago(1), price(100));
    await PricesRepository.$savePrices(ago(-30), price(7));
    const [[{ id }]] = await DB.query('SELECT id FROM prices WHERE USD = 100') as any;

    expect(await PricesRepository.$getLatestPriceId()).toBe(id);
    expect(await PricesRepository.$getLatestPriceTime()).toBe(ago(1));
    expect((await PricesRepository.$getLatestConversionRates()).USD).toBe(100);
    await DB.query('UPDATE prices SET EUR = 90 WHERE id = ?', [id]);
    expect((await PricesRepository.$getNearestHistoricalPrice(ago(0)))!.exchangeRates.USDEUR).toBe(0.9);
    const all = await PricesRepository.$getHistoricalPrices();
    expect([all!.exchangeRates.USDEUR, all!.prices.map((p) => p.USD)]).toEqual([0.9, [100]]);
  });
});
