import { anchorSpend } from '../../__integration_tests__/nonstandard-fixtures';
import { TransactionFlags } from '../../mempool.interfaces';
import { undoChanges } from './flag-log';
import { judge, readNonstandardOptions, withoutMarks } from './recalculate-nonstandard';

const DRY = { MODE: 'dry-run', TEMPLATES: 'yes', START: '863501', END: '981900', CONTROL: '971000,981800', PAUSE_MS: '50', PAUSE_FROM: '03:20', PAUSE_TO: '04:30', MIN_FREE_GB: '100', DISK_PATH: '/' };
const { CONTROL: _control, ...WITHOUT_CONTROL } = DRY;
const WRITE = { ...WITHOUT_CONTROL, MODE: 'write', FLAG_LOG: '/tmp/log.ndjson' };

describe('the settings of a run over the non-standard marks', () => {
  const BOTH = { templates: true, start: 863501, end: 981900, pauseMs: 50, dailyPause: { from: '03:20', to: '04:30' }, minFreeBytes: 100e9, diskPath: '/' };
  it('reads them all', () => {
    expect(readNonstandardOptions(DRY)).toEqual({ ...BOTH, write: false, control: [971000, 981800], flagLog: null });
    expect(readNonstandardOptions(WRITE)).toEqual({ ...BOTH, write: true, control: [], flagLog: '/tmp/log.ndjson' });
    expect(readNonstandardOptions({ ...DRY, TEMPLATES: 'no' }).templates).toBe(false);
  });
  it.each(Object.keys(DRY))('refuses a dry run without %s', (name) => {
    expect(() => readNonstandardOptions({ ...DRY, [name]: undefined })).toThrow(new RegExp(name));
  });
  it('refuses to write without a log', () => {
    expect(() => readNonstandardOptions({ ...WRITE, FLAG_LOG: undefined })).toThrow(/FLAG_LOG is missing/);
  });
  it.each([
    [DRY, { MODE: 'yes' }, /MODE/], [DRY, { TEMPLATES: 'true' }, /TEMPLATES/], [DRY, { FLAG_LOG: '/tmp/log' }, /keeps no log/],
    [WRITE, { CONTROL: '971000' }, /CONTROL belongs to a dry run/], [DRY, { CONTROL: '971000,x' }, /CONTROL is not a whole number: x/],
    [DRY, { CONTROL: '863500' }, /CONTROL names 863500/], [DRY, { START: '981901' }, /above END/], [DRY, { PAUSE_TO: '03:20' }, /both/],
  ])('refuses %j with %j', (env, wrong, message) => {
    expect(() => readNonstandardOptions({ ...env, ...wrong } as NodeJS.ProcessEnv)).toThrow(message);
  });
});

describe('judge', () => {
  it('clears a standard transaction that spends an anchor output, from the height on at which that became standard', () => {
    expect(judge(anchorSpend(), 981_800)).toBe('cleared');
    expect(judge(anchorSpend(), 863_501)).toBe('cleared');
    expect(judge(anchorSpend(), 863_500)).toBe('nonstandard');
  });
  it('keeps the mark of a transaction that is non-standard for another reason as well', () => {
    expect(judge(anchorSpend({ weight: 400_001 }), 981_800)).toBe('nonstandard');
  });
  it('keeps the mark of a transaction that spends an output nobody knows', () => {
    expect(judge(anchorSpend({ prevoutScript: '51024e74' }), 981_800)).toBe('nonstandard');
  });
  it('does not touch a standard transaction without an anchor input', () => {
    expect(judge(anchorSpend({ prevoutScript: `0014${'ab'.repeat(20)}`, prevoutType: 'v0_p2wpkh' }), 981_800)).toBe('otherCause');
  });
  it('decides nothing without the transaction or an output it spends', () => {
    const tx = anchorSpend();
    (tx.vin[0] as { prevout: unknown }).prevout = null;
    expect([judge(undefined, 981_800), judge(tx, 981_800)]).toEqual(['unknown', 'unknown']);
  });
});

describe('withoutMarks', () => {
  const MARK = TransactionFlags.nonstandard;
  const stored = (...flags: (string | number)[]): string => JSON.stringify(flags.map((f, i) => ({ txid: `${i}`, fee: 1.5, vsize: 141.25, value: 1, rate: 7.123456789012345, flags: f, time: 1 })));

  it('takes only that bit, only from the named transactions, and names each change', () => {
    const high = 1n << 60n;
    const text = stored(`${high | MARK | 4n}`, Number(MARK | 4n), `${MARK}`, '4');
    const result = withoutMarks(text, new Set(['0', '1', '3']));
    expect(result.text).toBe(stored(`${high | 4n}`, 4, `${MARK}`, '4'));
    expect(result.changes).toEqual([['0', `${high | MARK | 4n}`, `${high | 4n}`], ['1', Number(MARK | 4n), 4]]);
    expect(undoChanges(result.text, result.changes)).toBe(text);
  });
  it('leaves a text without a named mark as it is', () => {
    expect(withoutMarks(stored('4', '36'), new Set(['0']))).toEqual({ text: stored('4', '36'), changes: [] });
  });
  it('refuses a text it could not restore to the character', () => {
    expect(() => withoutMarks(`${stored(`${MARK}`)} `, new Set(['0']))).toThrow(/restored to the character/);
  });
});
