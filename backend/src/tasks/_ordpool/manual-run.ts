/* eslint-disable no-console */

/** Two times of day, `hh:mm` in Berlin time; `from` belongs to the pause, `to` no longer. */
export interface DailyPause { from: string; to: string }

/** A pause whose end is the earlier time of day goes past midnight. */
export function isPaused({ from, to }: DailyPause, now: Date): boolean {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return from < to ? time >= from && time < to : time >= from || time < to;
}

/** A setting that is a whole number. None is defaulted. */
export function readWhole(env: NodeJS.ProcessEnv, name: string): number {
  const text = env[name];
  if (!text || !/^\d+$/.test(text)) { throw new Error(`${name} is not a whole number: ${text}`); }
  return Number(text);
}

/** PAUSE_FROM and PAUSE_TO. */
export function readDailyPause(env: NodeJS.ProcessEnv): DailyPause {
  const time = (name: string): string => {
    const text = env[name];
    if (!text || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) { throw new Error(`${name} is not a time of day like 07:05: ${text}`); }
    return text;
  };
  const pause = { from: time('PAUSE_FROM'), to: time('PAUSE_TO') };
  if (pause.from === pause.to) { throw new Error(`PAUSE_FROM and PAUSE_TO are both ${pause.from}`); }
  return pause;
}

/** What a program someone starts by hand needs around its work. */
export interface ManualRun<O> {
  /** Stands in front of every line the program writes. */
  name: string;
  usage: string;
  /** Reads the settings and throws when one is missing or wrong. */
  prepare: () => O | Promise<O>;
  /** Does the work; `stop` is aborted by SIGTERM and SIGINT and is obeyed between two blocks. */
  run: (options: O, stop: AbortSignal, log: (line: string) => void) => Promise<'complete' | 'stopped'>;
}

/** The exit code: 0 complete, 1 stopped by an error, 2 wrong usage, 3 stopped by a signal. */
export async function runManually<O>({ name, usage, prepare, run }: ManualRun<O>): Promise<number> {
  let options: O;
  try {
    options = await prepare();
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\nUsage: ${usage}`);
    return 2;
  }
  const log = (line: string): void => console.log(`${name}: ${line}`);
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      log(`${signal}, stopping after the current block`);
      stop.abort();
    });
  }
  try {
    return await run(options, stop.signal, log) === 'complete' ? 0 : 3;
  } catch (e) {
    console.error(`${name}: HALTED: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
}

/** Ends the process itself: the pool may hold a connection that no longer answers. */
export function startManually<O>(program: ManualRun<O>): void {
  runManually(program).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
