import { runManually } from './manual-run';

describe('a program started by hand', () => {
  let out: string[];
  let errors: string[];
  const program = { name: 'numbers', usage: 'N=n', prepare: () => 7, run: async (): Promise<'complete' | 'stopped'> => 'complete' };

  beforeEach(() => {
    [out, errors] = [[], []];
    jest.spyOn(console, 'log').mockImplementation((line) => { out.push(line); });
    jest.spyOn(console, 'error').mockImplementation((line) => { errors.push(line); });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  });

  it('ends with 0 when it is complete, and its lines carry its name', async () => {
    expect(await runManually({ ...program, run: async (n, _stop, log) => { log(`got ${n}`); return 'complete'; } })).toBe(0);
    expect([out, errors]).toEqual([['numbers: got 7'], []]);
  });

  it('ends with 2 and the usage on wrong settings, and does no work', async () => {
    const run = jest.fn();
    expect(await runManually({ ...program, prepare: async () => { throw new Error('N is missing'); }, run })).toBe(2);
    expect(errors).toEqual(['N is missing\nUsage: N=n']);
    expect(run).not.toHaveBeenCalled();
  });

  it('ends with 1 on an error in its work', async () => {
    expect(await runManually({ ...program, run: async () => { throw new Error('no database'); } })).toBe(1);
    expect(errors).toEqual(['numbers: HALTED: no database']);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('%s asks the work to stop, then it ends with 3', async (signal) => {
    const run = async (_n: number, stop: AbortSignal): Promise<'complete' | 'stopped'> => {
      process.emit(signal);
      return stop.aborted ? 'stopped' : 'complete';
    };
    expect(await runManually({ ...program, run })).toBe(3);
    expect(out).toEqual([`numbers: ${signal}, stopping after the current block`]);
  });
});
