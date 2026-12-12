// HACK -- Ordpool: the hourly indexer's block loops in mining.ts hand the event loop back
// between chunks (loop-yielder.ts) and still produce the same rows.

jest.mock('../../repositories/BlocksRepository', () => ({
  __esModule: true,
  default: {
    $getBlocksDifficulty: jest.fn(),
    $getBlocksWithoutPrice: jest.fn(),
    $saveBlockPrices: jest.fn(),
  },
}));
jest.mock('../../repositories/DifficultyAdjustmentsRepository', () => ({
  __esModule: true,
  default: {
    $getAdjustmentsHeights: jest.fn(),
    $saveAdjustments: jest.fn(),
  },
}));
jest.mock('../../repositories/PricesRepository', () => ({
  __esModule: true,
  default: { $getPricesTimesAndId: jest.fn() },
}));
jest.mock('../bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: {
    $getBlockHash: async () => '00'.repeat(32),
    $getBlock: async () => ({ timestamp: 1231006505, bits: 486604799, difficulty: 1 }),
  },
}));

import BlocksRepository from '../../repositories/BlocksRepository';
import DifficultyAdjustmentsRepository from '../../repositories/DifficultyAdjustmentsRepository';
import PricesRepository from '../../repositories/PricesRepository';
import { LoopYielder } from '../_ordpool/loop-yielder';
import mining from './mining';

describe('mining block loops yield to the event loop (ordpool)', () => {
  let yieldSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    // every iteration is due, so every iteration has to yield
    jest.spyOn(LoopYielder.prototype, 'due').mockReturnValue(true);
    yieldSpy = jest.spyOn(LoopYielder.prototype, 'yield');
  });

  afterEach(() => jest.restoreAllMocks());

  it('$indexDifficultyAdjustments saves the same adjustments and yields once per block', async () => {
    // heights 1..50; bits change at 20 and at 40, and 40 is indexed already
    const blocks = Array.from({ length: 50 }, (_, i) => {
      const height = i + 1;
      const epoch = height >= 40 ? 2 : height >= 20 ? 1 : 0;
      return { time: 1_600_000_000 + height * 600, height, bits: 100 + epoch, difficulty: 1000 * (epoch + 1) };
    });
    (BlocksRepository.$getBlocksDifficulty as jest.Mock).mockResolvedValue(blocks);
    (DifficultyAdjustmentsRepository.$getAdjustmentsHeights as jest.Mock).mockResolvedValue([40]);

    await mining.$indexDifficultyAdjustments();

    expect((DifficultyAdjustmentsRepository.$saveAdjustments as jest.Mock).mock.calls).toEqual([
      [{ time: 1_600_000_000 + 20 * 600, height: 20, difficulty: 2000, adjustment: 2 }],
    ]);
    expect(yieldSpy).toHaveBeenCalledTimes(50);
  });

  it('$indexBlockPrices links the same blocks to the same prices and yields once per block', async () => {
    (PricesRepository.$getPricesTimesAndId as jest.Mock).mockResolvedValue([
      { time: 100, id: 1, USD: 1 },
      { time: 200, id: 2, USD: 2 },
      { time: 300, id: 3, USD: 3 },
    ]);
    (BlocksRepository.$getBlocksWithoutPrice as jest.Mock).mockResolvedValue([
      { height: 800000, timestamp: 150 },
      { height: 800001, timestamp: 250 },
      { height: 800002, timestamp: 400 }, // newer than every price: stays unlinked
    ]);

    await mining.$indexBlockPrices();

    expect((BlocksRepository.$saveBlockPrices as jest.Mock).mock.calls).toEqual([
      [[{ height: 800000, priceId: 2 }, { height: 800001, priceId: 3 }]],
    ]);
    expect(yieldSpy).toHaveBeenCalledTimes(3);
  });
});
