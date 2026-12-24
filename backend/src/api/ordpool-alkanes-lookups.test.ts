jest.mock('../repositories/AlkaneMetadataRepository', () => ({
  __esModule: true,
  default: { $getByAlkaneId: jest.fn(async () => null), $upsert: jest.fn(async () => undefined) },
}));
jest.mock('./explorer/_ordpool/alkanes-rpc-config', () => ({
  getAlkanesRpcConfig: () => ({ urls: ['http://one.test', 'http://two.test'], timeoutMs: 5000, negativeCacheMs: 3_600_000 }),
}));
jest.mock('./ordpool-fetch', () => ({ __esModule: true, fetchWithTimeout: jest.fn() }));

import repository from '../repositories/AlkaneMetadataRepository';
import { ALKANES_HOST_PAUSE_MS, ALKANES_LOOKUP_LIMITS, ALKANES_NAMELESS_MAX, alkaneIdOf, AlkanesBusyError, AlkanesMetadataService } from './ordpool-alkanes-metadata';
import { fetchWithTimeout } from './ordpool-fetch';

const U128_MAX = ((1n << 128n) - 1n).toString();
const hex = (text: string): string => '0x' + Buffer.from(text).toString('hex');
const answer = (data: string, status = 200): Response => new Response(JSON.stringify({ result: { execution: { data } } }), { status });
const fetchMock = fetchWithTimeout as jest.Mock;
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) { await Promise.resolve(); } };

describe('alkaneIdOf', () => {
  it.each([
    ['2', '0', '2:0'], ['02', '007', '2:7'], ['4', U128_MAX.slice(0, 38), `4:${U128_MAX.slice(0, 38)}`],
    ['4', U128_MAX, null], ['2', (BigInt(U128_MAX) + 1n).toString(), null], ['9'.repeat(40), '0', null],
    ['1'.repeat(20), '1'.repeat(19), `${'1'.repeat(20)}:${'1'.repeat(19)}`], ['1'.repeat(20), '1'.repeat(20), null],
    ['-1', '0', null], ['a', '0', null], ['', '0', null],
  ])('%s and %s: %s', (block, tx, id) => expect(alkaneIdOf(block, tx)).toBe(id));
});

describe('alkane lookups', () => {
  let service: AlkanesMetadataService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    fetchMock.mockReset().mockImplementation(async () => answer('0x'));
    service = new AlkanesMetadataService();
  });
  afterEach(() => jest.useRealTimers());

  it('200 ids of many visitors: two lookups at once, the queue is bounded, the rest is told to come back', async () => {
    let open = 0, most = 0;
    const finish: Array<() => void> = [];
    fetchMock.mockImplementation(() => new Promise((resolve) => { most = Math.max(most, ++open); finish.push(() => { open--; resolve(answer(hex('A'))); }); }));
    const asked = Array.from({ length: 200 }, (_, i) => service.$getAlkaneMetadata(`2:${i}`, `visitor ${i}`).then(() => 'ok', (e) => e));
    await settle();
    expect(open).toBe(2 * 3);
    while (finish.length) { finish.splice(0).forEach((f) => f()); await settle(); }
    const results = await Promise.all(asked);
    expect(most).toBe(2 * 3);
    expect(results.filter((r) => r === 'ok')).toHaveLength(ALKANES_LOOKUP_LIMITS.concurrency + ALKANES_LOOKUP_LIMITS.maxQueue);
    expect(results.filter((r) => r instanceof AlkanesBusyError)).toHaveLength(178);
  });

  it('one visitor has one lookup at a time', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    for (const id of ['2:1', '2:2']) { service.$getAlkaneMetadata(id, 'a').catch(() => undefined); }
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    service.$getAlkaneMetadata('2:3', 'b').catch(() => undefined);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('an id without a name is remembered for an hour, and not in the database', async () => {
    for (let i = 0; i < 2; i++) {
      expect(await service.$getAlkaneMetadata('4:4', 'a')).toMatchObject({ alkaneId: '4:4', name: null });
    }
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(repository.$upsert).not.toHaveBeenCalled();
    jest.setSystemTime(Date.now() + 3_600_000);
    fetchMock.mockImplementation(async () => answer(hex('A')));
    expect(await service.$getAlkaneMetadata('4:4', 'a')).toMatchObject({ name: 'A', fetchAttempts: 2 });
    expect(repository.$upsert).toHaveBeenCalledTimes(1);
  });

  it('remembers a bounded number of ids without a name, the oldest goes first', async () => {
    for (let i = 0; i <= ALKANES_NAMELESS_MAX; i++) { await service.$getAlkaneMetadata(`4:${i}`, 'a'); }
    fetchMock.mockClear();
    await service.$getAlkaneMetadata('4:1', 'a');
    expect(fetchMock).not.toHaveBeenCalled();
    await service.$getAlkaneMetadata('4:0', 'a');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('a server that answers 429 is left alone for a minute, the other one is asked', async () => {
    fetchMock.mockImplementation(async (url: string) => url === 'http://one.test' ? answer('', 429) : answer(hex('A')));
    expect((await service.$getAlkaneMetadata('2:1', 'a'))?.name).toBe('A');
    fetchMock.mockClear();
    await service.$getAlkaneMetadata('2:2', 'a');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('http://two.test'));
    jest.setSystemTime(Date.now() + ALKANES_HOST_PAUSE_MS);
    fetchMock.mockClear();
    await service.$getAlkaneMetadata('2:3', 'a');
    expect(fetchMock.mock.calls[0][0]).toBe('http://one.test');
  });

  it('nothing is remembered about an id while a server is left alone and the others give no name', async () => {
    fetchMock.mockImplementation(async (url: string) => url === 'http://one.test' ? answer('', 429) : answer('0x'));
    for (let i = 0; i < 2; i++) { await expect(service.$getAlkaneMetadata('2:1', 'a')).rejects.toBeInstanceOf(AlkanesBusyError); }
    jest.setSystemTime(Date.now() + ALKANES_HOST_PAUSE_MS);
    fetchMock.mockImplementation(async () => answer(hex('A')));
    expect((await service.$getAlkaneMetadata('2:1', 'a'))?.name).toBe('A');
  });

  it('keeps only what the columns of the table hold', async () => {
    const [name, symbol, supply] = [64, 32, 16].map((n) => hex('a'.repeat(n)));
    const give = (values: string[]) => fetchMock.mockImplementation(async (_url: string, init: { body: string }) => answer(values[[99, 100, 101].indexOf(JSON.parse(init.body).id)]));
    give([name, symbol, supply]);
    expect(await service.$getAlkaneMetadata('2:1', 'a')).toMatchObject({ name: 'a'.repeat(64), symbol: 'a'.repeat(32), totalSupply: BigInt('0x' + '61'.repeat(16)).toString() });
    give([name, symbol + '61', supply + '61']);
    expect(await service.$getAlkaneMetadata('2:2', 'a')).toMatchObject({ name: 'a'.repeat(64), symbol: null, totalSupply: null });
    give([name + '61', symbol, supply]);
    expect(await service.$getAlkaneMetadata('2:3', 'a')).toMatchObject({ name: null });
  });
});
