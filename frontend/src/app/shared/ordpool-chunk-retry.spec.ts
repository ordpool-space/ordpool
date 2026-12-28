import { CHUNK_RETRY_WAITS_MS, withChunkRetry } from './ordpool-chunk-retry';

/** The bundler's error, named as its runtime names it. */
const missing = (n: number): Error => Object.assign(new Error(`Loading chunk 6914 failed. (${n})`), { name: 'ChunkLoadError' });

describe('withChunkRetry', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('a part that is there is asked for once', async () => {
    const load = jest.fn().mockResolvedValue('part');
    await expect(withChunkRetry(load)(6914)).resolves.toBe('part');
    expect(load.mock.calls).toEqual([[6914]]);
  });

  it('404, 404, then the part: asked again after one and after two more seconds', async () => {
    const load = jest.fn().mockRejectedValueOnce(missing(1)).mockRejectedValueOnce(missing(2)).mockResolvedValue('part');
    const part = withChunkRetry(load)(6914);
    await jest.advanceTimersByTimeAsync(999);
    expect(load).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(load).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await expect(part).resolves.toBe('part');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('a part that stays away ends: the last error reaches the caller and nothing is asked again', async () => {
    let n = 0;
    const load = jest.fn().mockImplementation(() => Promise.reject(missing(++n)));
    const failed = withChunkRetry(load)(6914).then(() => null, (e: Error) => e);
    await jest.advanceTimersByTimeAsync(CHUNK_RETRY_WAITS_MS.reduce((a, b) => a + b, 0));
    expect(await failed).toMatchObject({ name: 'ChunkLoadError', message: 'Loading chunk 6914 failed. (6)' });
    await jest.advanceTimersByTimeAsync(600_000);
    expect(load).toHaveBeenCalledTimes(6);
  });

  it('the waits together outlast the half minute a deploy needs', () => {
    expect(CHUNK_RETRY_WAITS_MS.reduce((a, b) => a + b, 0)).toBe(31_000);
  });

  it('an error inside a part is no missing part and is not repeated', async () => {
    const load = jest.fn().mockRejectedValue(new TypeError('x is undefined'));
    await expect(withChunkRetry(load)(6914)).rejects.toThrow('x is undefined');
    expect(load).toHaveBeenCalledTimes(1);
  });
});
