import logger from '../logger';

jest.mock('../api/bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: {}, bitcoinCoreApi: {} }));
const transactionUtils = jest.requireActual('../api/transaction-utils').default;

// electrs answers 404 for a tx it has not indexed yet; the retry fetches it from
// Core. That path is routine and must not reach the error log, which
// journald-err-watch turns into an alarm.
describe('$getTransactionExtendedRetry logging', () => {
  const tx = { txid: 'ab'.repeat(32) };
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  const withFirstFailure = (error: unknown) => jest.spyOn(transactionUtils, '$getTransactionExtended')
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(tx);

  it('logs nothing when electrs answers 404 and Core has the tx', async () => {
    const spy = withFirstFailure(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }));
    await expect(transactionUtils.$getTransactionExtendedRetry(tx.txid)).resolves.toBe(tx);
    expect(spy).toHaveBeenLastCalledWith(tx.txid, false, false, true, false);
    expect(logger.err).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns, never errs, on any other first failure', async () => {
    withFirstFailure(Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } }));
    await expect(transactionUtils.$getTransactionExtendedRetry(tx.txid)).resolves.toBe(tx);
    expect(logger.err).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('status code 503'));
  });
});
