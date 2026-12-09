jest.mock('../../api/bitcoin/bitcoin-client', () => ({ __esModule: true, default: { getBlockHash: jest.fn(), getBlock: jest.fn() } }));

import bitcoinCore from '../../api/bitcoin/bitcoin-client';
import { findInscriptions, scan } from './detect-pre-first-inscription-height';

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

describe('x15 scan: scan over a height range', () => {
  // bitcoind getblock verbosity 2 shape, the fields convertVerboseBlockToSimplePlus reads
  function verboseBlock(height: number, witness: string[]): any {
    const vin = [{ txid: '00'.repeat(32), vout: 0, txinwitness: witness, sequence: 4294967293 }];
    const vout = [{ value: 0.00000546, n: 0, scriptPubKey: { hex: '5120' + '33'.repeat(32), type: 'witness_v1_taproot' } }];
    return { hash: height.toString(16).padStart(64, '0'), height, time: 1650000000, tx: [{ txid: height.toString(16).padStart(64, 'a'), vin, vout }] };
  }

  it('reads every block once, pauses between blocks, and prints one result line', async () => {
    const core = bitcoinCore as unknown as { getBlockHash: jest.Mock; getBlock: jest.Mock };
    core.getBlockHash.mockImplementation(async (h: number) => h.toString(16).padStart(64, '0'));
    core.getBlock.mockImplementation(async (hash: string) => {
      const height = parseInt(hash, 16);
      return verboseBlock(height, height === 709633 ? [ENVELOPE, 'c0' + '11'.repeat(32)] : ['3044' + '00'.repeat(70), '02' + '11'.repeat(32)]);
    });
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const t0 = Date.now();

    const found = await scan(709632, 709634, 20);

    expect(Date.now() - t0).toBeGreaterThanOrEqual(40);
    expect(core.getBlockHash.mock.calls.map(([h]) => h)).toEqual([709632, 709633, 709634]);
    expect(found).toEqual([{ height: 709633, inscriptionId: `${(709633).toString(16).padStart(64, 'a')}i0`, contentType: 'text/plain' }]);
    const lines = log.mock.calls.map(([l]) => String(l)).filter((l) => l.startsWith('x15-scan-result '));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0].slice('x15-scan-result '.length))).toEqual({ start: 709632, end: 709634, scanned: 3, found });
    log.mockRestore();
  });
});
