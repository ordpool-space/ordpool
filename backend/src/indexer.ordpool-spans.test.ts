// HACK -- Ordpool: the hourly indexer run reports its event-loop stalls under named spans.

const lines: string[] = [];

jest.mock('./api/_ordpool/loop-stall-monitor', () => {
  const { LoopStallMonitor } = jest.requireActual('./api/_ordpool/loop-stall-monitor');
  return {
    __esModule: true,
    LoopStallMonitor,
    default: new LoopStallMonitor({ tickMs: 5, reportMs: 50, now: () => Date.now(), log: (line: string) => lines.push(line) }),
  };
});

// Fake time, so host load moves no measurement: a step that blocks moves the
// clock while no timer can run, so the drift timer fires that much late, as on
// a blocked loop; nothing else moves the clock.

/** Blocks the thread for `ms`, the way a long synchronous loop does. */
function blockFor(ms: number): void {
  jest.setSystemTime(Date.now() + ms);
}

const calls: string[] = [];
const step = (name: string, result: any = undefined, block = 0) => jest.fn(async () => {
  calls.push(name);
  if (block) { blockFor(block); }
  return result;
});

jest.mock('./api/common', () => ({ Common: { indexingEnabled: () => true, blockPricesIndexingEnabled: () => true } }));
jest.mock('./api/mempool', () => ({ __esModule: true, default: { hasPriority: () => false } }));
jest.mock('./config', () => ({
  __esModule: true,
  default: { FIAT_PRICE: { ENABLED: true }, MEMPOOL: { NETWORK: 'mainnet' } },
}));
jest.mock('./api/bitcoin/bitcoin-client', () => ({
  __esModule: true,
  default: {
    getBlockchainInfo: async () => ({ blocks: 10, headers: 10 }),
    getIndexInfo: async () => ({}),
  },
}));
jest.mock('./tasks/price-updater', () => ({ __esModule: true, default: { $run: step('priceUpdater.$run'), historyInserted: true } }));
jest.mock('./repositories/PricesRepository', () => ({ __esModule: true, default: { $getLatestPriceId: async () => 1 } }));
jest.mock('./api/blocks', () => ({
  __esModule: true,
  default: {
    $generateBlockDatabase: step('blocks.$generateBlockDatabase', true, 120),
    $indexCoinbaseAddresses: step('blocks.$indexCoinbaseAddresses'),
    $generateBlocksSummariesDatabase: step('blocks.$generateBlocksSummariesDatabase'),
    $generateCPFPDatabase: step('blocks.$generateCPFPDatabase'),
    $generateAuditStats: step('blocks.$generateAuditStats'),
    $indexBlocksFirstSeen: step('blocks.$indexBlocksFirstSeen'),
    $classifyBlocks: step('blocks.$classifyBlocks'),
    $updateBlocksMissingBip54Tag: step('blocks.$updateBlocksMissingBip54Tag'),
  },
}));
jest.mock('./api/mining/mining', () => ({
  __esModule: true,
  default: {
    $indexBlockPrices: step('mining.$indexBlockPrices'),
    $indexDifficultyAdjustments: step('mining.$indexDifficultyAdjustments', undefined, 120),
    $generateNetworkHashrateHistory: step('mining.$generateNetworkHashrateHistory'),
    $generatePoolHashrateHistory: step('mining.$generatePoolHashrateHistory'),
    $indexCoinStatsIndex: step('mining.$indexCoinStatsIndex'),
  },
}));
jest.mock('./replication/AuditReplication', () => ({ __esModule: true, default: { $sync: step('auditReplicator.$sync') } }));
jest.mock('./replication/StatisticsReplication', () => ({ __esModule: true, default: { $sync: step('statisticsReplicator.$sync') } }));
jest.mock('./repositories/AccelerationRepository', () => ({ __esModule: true, default: { $indexPastAccelerations: step('AccelerationRepository.$indexPastAccelerations') } }));
jest.mock('./repositories/BlocksAuditsRepository', () => ({ __esModule: true, default: { $migrateAuditsV0toV1: step('BlocksAuditsRepository.$migrateAuditsV0toV1') } }));
jest.mock('./repositories/BlocksRepository', () => ({ __esModule: true, default: { $migrateBlocks: step('BlocksRepository.$migrateBlocks') } }));

import loopStallMonitor from './api/_ordpool/loop-stall-monitor';
import indexer from './indexer';

describe('Indexer.$run stall journal spans (ordpool)', () => {
  beforeAll(() => { jest.useFakeTimers({ now: 0 }); });
  afterAll(() => { loopStallMonitor.stop(); jest.useRealTimers(); });

  it('runs every step under an indexer.* span and names the step a stall happened in', async () => {
    const spanSpy = jest.spyOn(loopStallMonitor, 'span');
    loopStallMonitor.start();

    await indexer.$run();
    // the fire-and-forget tasks (block prices, classification) settle on the next turns
    await jest.advanceTimersByTimeAsync(50);

    expect(spanSpy.mock.calls.map(([label]) => label)).toEqual([
      'indexer.priceUpdater.$run',
      'indexer.checkAvailableCoreIndexes',
      'indexer.blocks.$generateBlockDatabase',
      'indexer.blocksPrices',
      'indexer.blocks.$indexCoinbaseAddresses',
      'indexer.mining.$indexDifficultyAdjustments',
      'indexer.mining.$generateNetworkHashrateHistory',
      'indexer.mining.$generatePoolHashrateHistory',
      'indexer.blocks.$generateBlocksSummariesDatabase',
      'indexer.blocks.$generateCPFPDatabase',
      'indexer.blocks.$generateAuditStats',
      'indexer.blocks.$indexBlocksFirstSeen',
      'indexer.auditReplicator.$sync',
      'indexer.statisticsReplicator.$sync',
      'indexer.AccelerationRepository.$indexPastAccelerations',
      'indexer.BlocksAuditsRepository.$migrateAuditsV0toV1',
      'indexer.BlocksRepository.$migrateBlocks',
      'indexer.blocks.$classifyBlocks',
      'indexer.blocks.$updateBlocksMissingBip54Tag',
    ]);
    // the run still calls the same steps
    expect(calls).toEqual(expect.arrayContaining([
      'priceUpdater.$run', 'blocks.$generateBlockDatabase', 'mining.$indexBlockPrices', 'blocks.$indexCoinbaseAddresses',
      'mining.$indexDifficultyAdjustments', 'BlocksRepository.$migrateBlocks', 'blocks.$classifyBlocks',
    ]));

    const stallLines = lines.filter((line) => line.startsWith('ordpool loop stall'));
    expect(stallLines.some((line) => line.includes('indexer.blocks.$generateBlockDatabase'))).toBe(true);
    expect(stallLines.some((line) => line.includes('indexer.mining.$indexDifficultyAdjustments'))).toBe(true);
    expect(stallLines.some((line) => line.includes('none of the named jobs'))).toBe(false);
  });
});
