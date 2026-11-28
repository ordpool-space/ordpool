import * as fs from 'fs';
import * as path from 'path';
import { OrdpoolTransactionFlags } from 'ordpool-parser';

jest.mock('../../logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), info: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));

import logger from '../../logger';
import { acceptedTxids, BroadcastLogDeps, MAX_ORIGIN_LENGTH, recordBroadcast, traitsOf } from './ordpool-broadcast-log';

// A captured mainnet reveal with one text/plain inscription (vendored from
// ordpool-parser's testdata, see ordpool-content-ssr.integration.test.ts).
const REVEAL_TXID = '430901147831e41111aced3895ee4b9742cf72ac3cffa132624bd38c551ef379';
const revealTx = () => JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../explorer/_ordpool/__fixtures__', `tx_${REVEAL_TXID}.json`), 'utf8'));

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

/** bitcoind's submitpackage result as electrs relays it (shape: ordpool-sdk PackageSubmitResult). */
function packageAnswer(msg: string, results: Record<string, { txid: string; error?: string | null }>): string {
  return JSON.stringify({ package_msg: msg, 'tx-results': results });
}

describe('acceptedTxids', () => {
  test('POST /tx: a 200 whose body is the txid', () => {
    expect(acceptedTxids('tx', 200, A)).toEqual([A]);
    expect(acceptedTxids('tx', 200, `${A}\n`)).toEqual([A]);
  });

  test('POST /tx: a refusal or an unexpected body accepted nothing', () => {
    expect(acceptedTxids('tx', 400, 'sendrawtransaction RPC error: {"code":-26,"message":"bad-txns"}')).toEqual([]);
    expect(acceptedTxids('tx', 200, 'not a txid')).toEqual([]);
    expect(acceptedTxids('tx', 200, A.toUpperCase())).toEqual([]);
  });

  test('POST /txs/package: every entry without an error, null error included', () => {
    expect(acceptedTxids('package', 200, packageAnswer('success', {
      w1: { txid: A }, w2: { txid: B, error: null },
    }))).toEqual([A, B]);
  });

  test('POST /txs/package: a refused entry is left out, the accepted one stays', () => {
    expect(acceptedTxids('package', 200, packageAnswer('transaction failed', {
      w1: { txid: A }, w2: { txid: B, error: 'mandatory-script-verify-flag-failed' },
    }))).toEqual([A]);
  });

  test('POST /txs/package: nothing accepted, or an answer this is not', () => {
    expect(acceptedTxids('package', 200, packageAnswer('transaction failed', { w1: { txid: A, error: 'bad' } }))).toEqual([]);
    expect(acceptedTxids('package', 400, packageAnswer('success', { w1: { txid: A } }))).toEqual([]);
    expect(acceptedTxids('package', 200, 'not json')).toEqual([]);
    expect(acceptedTxids('package', 200, 'null')).toEqual([]);
    expect(acceptedTxids('package', 200, JSON.stringify({ package_msg: 'success' }))).toEqual([]);
  });
});

describe('traitsOf', () => {
  test('a reveal with one inscription: count 1 and the inscription bits ordpool-parser sets', async () => {
    const traits = await traitsOf(revealTx());
    expect(traits.inscriptionCount).toBe(1);
    expect(traits.ordpoolFlags & OrdpoolTransactionFlags.ordpool_inscription).toBe(OrdpoolTransactionFlags.ordpool_inscription);
    expect(traits.ordpoolFlags & OrdpoolTransactionFlags.ordpool_inscription_mint).toBe(OrdpoolTransactionFlags.ordpool_inscription_mint);
    expect(traits.ordpoolFlags & OrdpoolTransactionFlags.ordpool_cat21_mint).toBe(0n);
  });
});

describe('recordBroadcast', () => {
  function deps(overrides: Partial<BroadcastLogDeps> = {}): BroadcastLogDeps & { calls: unknown[][] } {
    const calls: unknown[][] = [];
    return {
      calls,
      fetchTx: async () => revealTx(),
      query: async (_sql, params) => { calls.push(params); return [{}]; },
      ...overrides,
    };
  }

  beforeEach(() => jest.clearAllMocks());

  test('stores txid, endpoint, origin and the parser traits', async () => {
    const d = deps();
    await recordBroadcast(d, 'package', 'https://ordpool.space', [REVEAL_TXID]);
    expect(d.calls).toHaveLength(1);
    const [txid, endpoint, origin, count, flags] = d.calls[0] as [string, string, string, number, string];
    expect([txid, endpoint, origin, count]).toEqual([REVEAL_TXID, 'package', 'https://ordpool.space', 1]);
    expect(BigInt(flags) & OrdpoolTransactionFlags.ordpool_inscription_mint).toBe(OrdpoolTransactionFlags.ordpool_inscription_mint);
  });

  test('no Origin is stored as NULL, an overlong one is cut', async () => {
    const d = deps();
    await recordBroadcast(d, 'tx', undefined, [REVEAL_TXID]);
    await recordBroadcast(d, 'tx', '', [REVEAL_TXID]);
    await recordBroadcast(d, 'tx', 'x'.repeat(1000), [REVEAL_TXID]);
    expect(d.calls.map((c) => c[2])).toEqual([null, null, 'x'.repeat(MAX_ORIGIN_LENGTH)]);
  });

  test('a transaction that cannot be read is stored with unknown (NULL) traits, never guessed', async () => {
    const d = deps({ fetchTx: async () => { throw new Error('electrs /tx answered 404'); } });
    await recordBroadcast(d, 'tx', undefined, [A]);
    expect(d.calls).toEqual([[A, 'tx', null, null, null]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(A), 'Ordpool');
  });

  test('a database failure is logged and does not stop the next transaction', async () => {
    const seen: string[] = [];
    const d = deps({
      query: async (_sql, params) => {
        seen.push(params[0] as string);
        if (params[0] === A) { throw new Error('ER_NO_SUCH_TABLE'); }
        return [{}];
      },
    });
    await expect(recordBroadcast(d, 'package', undefined, [A, B])).resolves.toBeUndefined();
    expect(seen).toEqual([A, B]);
    expect(logger.err).toHaveBeenCalledWith(expect.stringContaining('ER_NO_SUCH_TABLE'), 'Ordpool');
  });
});
