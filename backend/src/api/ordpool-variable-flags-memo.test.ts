import { Common } from './common';
import ordpoolOtsTxidSet from './ordpool-ots-txid-set';
import { lookupVariableFlags } from './ordpool-variable-flags-memo';
import { TransactionExtended, TransactionFlags } from '../mempool.interfaces';
import { OrdpoolTransactionFlags } from 'ordpool-parser';

/**
 * The memo in getTransactionFlags must return exactly what the unmemoised early-return
 * path returns for the same inputs. Oracle: a structuredClone of the tx has no memo entry
 * (the memo is keyed by object), so calling getTransactionFlags on the clone runs the
 * original computation.
 *
 * The inputs are walked in Gray-code order on ONE object, so every step changes exactly
 * one input: a memo that ignores any input returns the previous step's result and fails.
 *
 * Fixture: src/__tests__/api/test-data/transactions-random.json, real esplora mempool
 * transactions (upstream mempool test data).
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fixture: TransactionExtended[] = require('../__tests__/api/test-data/transactions-random.json');

const ANCESTOR = [{ txid: 'aa'.repeat(32), fee: 100, weight: 400 }];
const DESCENDANT = [{ txid: 'bb'.repeat(32), fee: 100, weight: 400 }];

type Inputs = { child: boolean; parent: boolean; replacement: boolean; ots: boolean };

function grayCodeSequence(): Inputs[] {
  const seq: Inputs[] = [];
  for (let i = 0; i < 16; i++) {
    const g = i ^ (i >> 1);
    seq.push({ child: !!(g & 1), parent: !!(g & 2), replacement: !!(g & 4), ots: !!(g & 8) });
  }
  return seq;
}

function applyInputs(tx: TransactionExtended, inputs: Inputs): void {
  tx.ancestors = inputs.child ? ANCESTOR : [];
  tx.descendants = inputs.parent ? DESCENDANT : [];
  tx.replacement = inputs.replacement;
  ordpoolOtsTxidSet.reset();
  if (inputs.ots) {
    ordpoolOtsTxidSet.add(tx.txid);
  }
}

describe('getTransactionFlags memo (variable bits) on real mempool txs', () => {
  afterEach(() => ordpoolOtsTxidSet.reset());

  for (const original of fixture) {
    it(`returns the unmemoised result for every input change: ${original.txid}`, async () => {
      const tx: TransactionExtended = structuredClone(original);
      delete tx.flags;
      tx.flags = await Common.getTransactionFlags(tx);

      const seen = new Set<string>();
      // two passes: the first fills the memo, the second walks it with every entry warm
      for (let pass = 0; pass < 2; pass++) {
        for (const inputs of grayCodeSequence()) {
          applyInputs(tx, inputs);
          const oracle = await Common.getTransactionFlags(structuredClone(tx));
          const memoised = await Common.getTransactionFlags(tx);
          expect(memoised).toBe(oracle);
          // the second call on the same object with the same inputs comes from the memo
          expect(lookupVariableFlags(tx)).toBe(oracle);
          expect(await Common.getTransactionFlags(tx)).toBe(oracle);

          const flags = BigInt(oracle);
          expect((flags & TransactionFlags.cpfp_child) !== 0n).toBe(inputs.child);
          expect((flags & TransactionFlags.cpfp_parent) !== 0n).toBe(inputs.parent);
          expect((flags & TransactionFlags.replacement) !== 0n).toBe(inputs.replacement);
          expect((flags & OrdpoolTransactionFlags.ordpool_ots) !== 0n).toBe(inputs.ots);
          seen.add(oracle);
        }
      }
      expect(seen.size).toBe(16);
    });
  }

  it('a changed stored flags string is a different input', async () => {
    const [a, b] = fixture.map(t => structuredClone(t));
    delete a.flags;
    delete b.flags;
    a.flags = await Common.getTransactionFlags(a);
    b.flags = await Common.getTransactionFlags(b);
    expect(a.flags).not.toBe(b.flags);

    applyInputs(a, { child: false, parent: false, replacement: false, ots: false });
    expect(await Common.getTransactionFlags(a)).toBe(a.flags);
    a.flags = b.flags;
    expect(await Common.getTransactionFlags(a)).toBe(await Common.getTransactionFlags(structuredClone(a)));
    expect(await Common.getTransactionFlags(a)).toBe(b.flags);
  });

  it('a tx without stored flags is never served from the memo', async () => {
    const tx: TransactionExtended = structuredClone(fixture[0]);
    delete tx.flags;
    expect(lookupVariableFlags(tx)).toBeUndefined();
    const full = await Common.getTransactionFlags(tx);
    expect(lookupVariableFlags(tx)).toBeUndefined();
    expect(BigInt(full) & TransactionFlags.rbf | BigInt(full) & TransactionFlags.no_rbf).not.toBe(0n);
  });
});
