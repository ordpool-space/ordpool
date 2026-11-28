const mockConfig = { DATABASE: { ENABLED: true } };
jest.mock('../config', () => ({ __esModule: true, default: mockConfig }));
jest.mock('../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../api/ordpool-ots-flag', () => ({ __esModule: true, attachIsOtsCommit: jest.fn() }));
const mockRecord = jest.fn(async () => undefined);
jest.mock('../api/_ordpool/ordpool-broadcast-log', () => ({
  ...jest.requireActual('../api/_ordpool/ordpool-broadcast-log'),
  recordBroadcast: (...args: unknown[]) => mockRecord(...args),
}));

import { broadcastLogObserver } from '../electrs-proxy-middleware';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const packageAnswer = JSON.stringify({ package_msg: 'transaction failed', 'tx-results': { w1: { txid: A }, w2: { txid: B, error: 'bad' } } });

describe('broadcastLogObserver', () => {
  beforeEach(() => { mockRecord.mockClear(); mockConfig.DATABASE.ENABLED = true; });

  test('records exactly what electrs accepted, with endpoint and origin', () => {
    const observe = broadcastLogObserver('http://127.0.0.1:3000');
    observe('package', 'https://ordpool.space', 200, packageAnswer);
    observe('tx', undefined, 200, B);
    expect(mockRecord.mock.calls.map((c) => (c as unknown[]).slice(1))).toEqual([
      ['package', 'https://ordpool.space', [A]],
      ['tx', undefined, [B]],
    ]);
  });

  test('records nothing when electrs accepted nothing', () => {
    const observe = broadcastLogObserver('http://127.0.0.1:3000');
    observe('tx', undefined, 400, 'bad-txns');
    observe('package', undefined, 200, JSON.stringify({ package_msg: 'transaction failed', 'tx-results': { w: { txid: A, error: 'x' } } }));
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('records nothing on a backend without a database', () => {
    mockConfig.DATABASE.ENABLED = false;
    broadcastLogObserver('http://127.0.0.1:3000')('tx', undefined, 200, A);
    expect(mockRecord).not.toHaveBeenCalled();
  });
});
