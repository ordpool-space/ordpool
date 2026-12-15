import config from '../config';

// testSetup.ts mocks the logger for every suite; this suite tests the real one.
const logger = jest.requireActual('../logger').default;

// isEnabled(priority) answers whether a line of that priority reaches stdout or syslog,
// so a caller can skip building a message nobody receives.
describe('logger.isEnabled', () => {
  const saved = { stdout: config.MEMPOOL.STDOUT_LOG_MIN_PRIORITY, syslog: { ...config.SYSLOG } };
  afterEach(() => {
    config.MEMPOOL.STDOUT_LOG_MIN_PRIORITY = saved.stdout;
    Object.assign(config.SYSLOG, saved.syslog);
  });

  it('follows the stdout threshold when syslog is off', () => {
    config.SYSLOG.ENABLED = false;
    config.MEMPOOL.STDOUT_LOG_MIN_PRIORITY = 'info';
    expect(logger.isEnabled('debug')).toBe(false);
    expect(logger.isEnabled('info')).toBe(true);
    expect(logger.isEnabled('err')).toBe(true);
    config.MEMPOOL.STDOUT_LOG_MIN_PRIORITY = 'debug';
    expect(logger.isEnabled('debug')).toBe(true);
  });

  it('a syslog threshold below stdout enables the priority too', () => {
    config.MEMPOOL.STDOUT_LOG_MIN_PRIORITY = 'info';
    config.SYSLOG.ENABLED = true;
    config.SYSLOG.MIN_PRIORITY = 'debug';
    expect(logger.isEnabled('debug')).toBe(true);
    config.SYSLOG.MIN_PRIORITY = 'info';
    expect(logger.isEnabled('debug')).toBe(false);
  });
});
