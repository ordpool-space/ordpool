/**
 * The log level of the config load: a missing alkanes-rpc.json is the normal
 * case on a server without one (the built-in endpoints apply) and logs at
 * info; a file that exists but cannot be read as config logs at warn.
 */
function loadWith(readFileSync: () => string) {
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), err: jest.fn(), notice: jest.fn() };
  let config: { urls: readonly string[] } | undefined;
  jest.isolateModules(() => {
    jest.doMock('fs', () => ({ ...jest.requireActual('fs'), readFileSync }));
    jest.doMock('../../../logger', () => ({ __esModule: true, default: logger }));
    config = require('./alkanes-rpc-config').getAlkanesRpcConfig();
  });
  return { logger, config };
}

function enoent(): never {
  const e: NodeJS.ErrnoException = new Error("ENOENT: no such file or directory, open 'alkanes-rpc.json'");
  e.code = 'ENOENT';
  throw e;
}

describe('Alkanes RPC config log level', () => {
  afterEach(() => jest.resetModules());

  it('a missing file logs at info, not warn, and the built-in endpoints apply', () => {
    const { logger, config } = loadWith(enoent);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][0]).toContain('ENOENT');
    expect(config?.urls).toEqual(['https://mainnet.subfrost.io/v4/jsonrpc', 'https://mainnet.sandshrew.io/v2/lasereyes']);
  });

  it('a file that is not JSON logs at warn', () => {
    const { logger, config } = loadWith(() => '{ not json');
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toContain('using fallback');
    expect(config?.urls).toHaveLength(2);
  });

  it('a file that cannot be read for another reason logs at warn', () => {
    const { logger } = loadWith(() => { const e: NodeJS.ErrnoException = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; });
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
