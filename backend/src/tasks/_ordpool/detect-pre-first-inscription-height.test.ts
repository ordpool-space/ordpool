jest.mock('../../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: {} }));

import { findInscriptions } from './detect-pre-first-inscription-height';

const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');

// A real ord envelope (OP_FALSE OP_IF "ord" content-type text/plain, body "hi")
// in a script-path witness, as bitcoind's verbosity-2 txinwitness carries it.
const ENVELOPE = '0063' + '03' + hex('ord') + '0101' + '0a' + hex('text/plain') + '00' + '02' + hex('hi') + '68';

function tx(txid: string, witness: string[] | undefined): any {
  return { txid, vin: [{ txid: '00'.repeat(32), vout: 0, witness }], vout: [] };
}

describe('x15 scan: findInscriptions (mapping X-15)', () => {
  it('reports an envelope at the height it was found', () => {
    expect(findInscriptions(709700, [tx('ab'.repeat(32), [ENVELOPE, 'c0' + '11'.repeat(32)])])).toEqual([
      { height: 709700, inscriptionId: `${'ab'.repeat(32)}i0`, contentType: 'text/plain' },
    ]);
  });

  it('reports nothing for transactions without an envelope or without a witness', () => {
    expect(findInscriptions(709700, [tx('cd'.repeat(32), ['3044' + '00'.repeat(70), '02' + '11'.repeat(32)]), tx('ef'.repeat(32), undefined)])).toEqual([]);
  });
});
