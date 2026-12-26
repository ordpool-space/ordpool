const mockDiskIgnore = jest.fn();
const mockRedisIgnore = jest.fn();
jest.mock('../api/disk-cache', () => ({ __esModule: true, default: { setIgnoreBlocksCache: () => mockDiskIgnore(), $saveCacheToDisk: jest.fn(async () => undefined) } }));
jest.mock('../api/redis-cache', () => ({ __esModule: true, default: { setIgnoreBlocksCache: () => mockRedisIgnore(), $updateBlocks: jest.fn(async () => undefined) } }));
jest.mock('../config', () => ({ __esModule: true, default: { DATABASE: { ENABLED: false }, MEMPOOL: { NETWORK: 'mainnet' } } }));
jest.mock('../database', () => ({ __esModule: true, default: { query: jest.fn(async () => [[]]) } }));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn(), tags: { mining: 'Mining' } },
}));
const mockPoolInDb = jest.fn();
jest.mock('../repositories/PoolsRepository', () => ({
  __esModule: true,
  default: {
    $getPoolByUniqueId: (...a: unknown[]) => mockPoolInDb(...a),
    $renameMiningPool: jest.fn(async () => undefined),
    $updateMiningPoolLink: jest.fn(async () => undefined),
    $updateMiningPoolTags: jest.fn(async () => undefined),
    $insertNewMiningPool: jest.fn(async () => undefined),
  },
}));
jest.mock('../repositories/BlocksRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../api/mining/mining', () => ({ __esModule: true, default: {} }));
jest.mock('../api/transaction-utils', () => ({ __esModule: true, default: {} }));
jest.mock('../api/blocks', () => ({ __esModule: true, default: { getBlocks: () => [] } }));

import { PoolConnection } from 'mysql2/promise';
import poolsParser from '../api/pools-parser';

// An entry in the bundled pools-v2.json format (`tags`, which setMiningPools turns into `regexes`).
const POOL = { id: 7, name: 'Foundry USA', link: 'https://foundrydigital.com', addresses: ['bc1qfoundry'], tags: ['Foundry'] };
const inDb = (over: Partial<{ name: string; link: string }> = {}) => ({
  id: 70, name: POOL.name, link: POOL.link, slug: 'foundryusa',
  addresses: JSON.stringify(POOL.addresses), regexes: JSON.stringify(POOL.tags), ...over,
});

// Every write goes through the mocked PoolsRepository, which receives it as an argument.
const connection = {} as unknown as PoolConnection;

describe('migratePoolsJson and the block caches', () => {
  beforeEach(() => {
    mockDiskIgnore.mockClear();
    mockRedisIgnore.mockClear();
    poolsParser.setMiningPools([{ ...POOL, addresses: [...POOL.addresses], tags: [...POOL.tags] }] as any);
  });

  test('unchanged pool definitions keep the cached blocks (every ordpool start runs this)', async () => {
    mockPoolInDb.mockResolvedValue(inDb());
    await poolsParser.migratePoolsJson(connection);
    expect(mockDiskIgnore).not.toHaveBeenCalled();
    expect(mockRedisIgnore).not.toHaveBeenCalled();
  });

  test('a changed pool definition drops the cached blocks, which may carry the old pool', async () => {
    mockPoolInDb.mockResolvedValue(inDb({ link: 'https://old.example' }));
    await poolsParser.migratePoolsJson(connection);
    expect(mockDiskIgnore).toHaveBeenCalledTimes(1);
    expect(mockRedisIgnore).toHaveBeenCalledTimes(1);
  });
});
