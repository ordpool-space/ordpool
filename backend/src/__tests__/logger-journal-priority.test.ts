// testSetup.ts mocks the logger for every suite; this suite tests the real one.
const logger = jest.requireActual('../logger').default;

// journald-err-watch on happysrv filters the journal on priority err. journald
// takes a line's priority from a leading `<N>` (SyslogLevelPrefix); without it
// every backend line is stored as info and no ERR ever reaches the watcher.
describe('logger priority prefix for journald', () => {
  const saved = process.env.JOURNAL_STREAM;
  let error: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let info: jest.SpyInstance;

  beforeEach(() => {
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (saved === undefined) { delete process.env.JOURNAL_STREAM; } else { process.env.JOURNAL_STREAM = saved; }
  });

  it('starts each line with the syslog priority when stdout is the journal', () => {
    process.env.JOURNAL_STREAM = '8:12345';
    logger.err('boom');
    logger.warn('careful');
    logger.info('hello');
    expect(error.mock.calls[0][0]).toMatch(/^<3>.* ERR: boom$/);
    expect(warn.mock.calls[0][0]).toMatch(/^<4>.* WARN: careful$/);
    expect(info.mock.calls[0][0]).toMatch(/^<6>.* INFO: hello$/);
  });

  it('writes no prefix outside systemd', () => {
    delete process.env.JOURNAL_STREAM;
    logger.err('boom');
    expect(error.mock.calls[0][0]).not.toMatch(/^</);
    expect(error.mock.calls[0][0]).toMatch(/ ERR: boom$/);
  });
});
