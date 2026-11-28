import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ordpool-disk-cache-'));
const MEMPOOL: Record<string, { txid: string }> = {};
for (let i = 0; i < 50; i++) { MEMPOOL[`tx${i}`] = { txid: `tx${i}` }; }

jest.mock('../config', () => ({
  __esModule: true,
  default: { MEMPOOL: { CACHE_ENABLED: true, CACHE_DIR, NETWORK: 'mainnet' } },
}));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn(), notice: jest.fn() },
}));
jest.mock('../api/mempool', () => ({ __esModule: true, default: { getMempool: () => MEMPOOL } }));
jest.mock('../api/blocks', () => ({ __esModule: true, default: { getBlocks: () => [], getBlockSummaries: () => [] } }));
jest.mock('../api/rbf-cache', () => ({ __esModule: true, default: { dump: () => ({ txs: [], trees: [], expiring: [] }) } }));
jest.mock('../api/common', () => ({ Common: { shuffleArray: () => undefined } }));

describe('the disk cache on SIGTERM (systemd stop)', () => {
  const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  let handler: (() => void) | undefined;

  beforeAll(() => {
    const before = process.listeners('SIGTERM');
    jest.isolateModules(() => { require('../api/disk-cache'); });
    handler = process.listeners('SIGTERM').find((l) => !before.includes(l)) as (() => void) | undefined;
  });

  afterAll(() => {
    if (handler) { process.removeListener('SIGTERM', handler); }
    exit.mockRestore();
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  });

  test('the disk cache registers a SIGTERM handler', () => {
    expect(handler).toBeDefined();
  });

  test('a stop writes the whole mempool to CACHE_DIR before the process exits', () => {
    handler?.();
    expect(exit).toHaveBeenCalledWith(0);

    const files = fs.readdirSync(CACHE_DIR).filter((f) => /^cache\d*\.json$/.test(f));
    expect(files).toContain('cache.json');
    expect(files).toHaveLength(25);
    expect(fs.readdirSync(CACHE_DIR).filter((f) => f.startsWith('tmp-'))).toEqual([]);

    const head = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, 'cache.json'), 'utf8'));
    expect(head.network).toBe('mainnet');
    const txids = files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), 'utf8')).mempoolArray.map((t: { txid: string }) => t.txid));
    expect(txids.sort()).toEqual(Object.keys(MEMPOOL).sort());
    expect(fs.existsSync(path.join(CACHE_DIR, 'rbfcache.json'))).toBe(true);
  });
});
