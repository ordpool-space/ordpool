import { getFirstInscriptionHeight } from 'ordpool-parser';

import { findInscriptions, rpcFromEnv, scan } from './detect-pre-first-inscription-height';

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
    return { hash: height.toString(16).padStart(64, '0'), height, time: 1650000000, tx: [{ txid: height.toString(16).padStart(64, 'a'), fee: 0.00001, vin, vout }] };
  }

  it('reads every block once, pauses between blocks, and prints one result line', async () => {
    const core = { getBlockHash: jest.fn(), getBlock: jest.fn() };
    core.getBlockHash.mockImplementation(async (h: number) => h.toString(16).padStart(64, '0'));
    core.getBlock.mockImplementation(async (hash: string) => {
      const height = parseInt(hash, 16);
      return verboseBlock(height, height === 709633 ? [ENVELOPE, 'c0' + '11'.repeat(32)] : ['3044' + '00'.repeat(70), '02' + '11'.repeat(32)]);
    });
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const progress = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const t0 = Date.now();

    const found = await scan(core, 709632, 709634, 20);

    expect(Date.now() - t0).toBeGreaterThanOrEqual(40);
    expect(core.getBlockHash.mock.calls.map(([h]) => h)).toEqual([709632, 709633, 709634]);
    expect(found).toEqual([{ height: 709633, inscriptionId: `${(709633).toString(16).padStart(64, 'a')}i0`, contentType: 'text/plain' }]);
    const lines = log.mock.calls.map(([l]) => String(l)).filter((l) => l.startsWith('x15-scan-result '));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0].slice('x15-scan-result '.length))).toEqual({ start: 709632, end: 709634, scanned: 3, found });
    log.mockRestore();
    progress.mockRestore();
  });
});

// Security asked for a run under an RPC user restricted to getblockhash and
// getblock, without the backend's configuration.
describe('x15 scan: its own RPC settings', () => {
  it('loads without mempool-config.json: neither config nor logger is imported', () => {
    const loaded: string[] = [];
    jest.isolateModules(() => {
      jest.doMock(require.resolve('../../config'), () => { loaded.push('config'); return {}; });
      jest.doMock(require.resolve('../../api/bitcoin/bitcoin-client'), () => { loaded.push('bitcoin-client'); return {}; });
      require('./detect-pre-first-inscription-height');
    });
    expect(loaded).toEqual([]);
    // testSetup.ts mocks the logger globally, so a logger import cannot be
    // caught by loading the module here; the logger loads mempool-config.json
    // at runtime. Checked in the source of the scan and its CLI entry instead.
    const fs = jest.requireActual('fs');
    for (const file of ['detect-pre-first-inscription-height.ts', 'height-range-cli.ts']) {
      expect(fs.readFileSync(`${__dirname}/${file}`, 'utf8')).not.toMatch(/from '\.\.\/\.\.\/logger'|require\('\.\.\/\.\.\/logger'\)/);
    }
  });

  it('takes host, port and user/password, or a cookie file, from X15_RPC_*', () => {
    expect(rpcFromEnv({ X15_RPC_HOST: '127.0.0.1', X15_RPC_PORT: '8332', X15_RPC_USER: 'x15', X15_RPC_PASSWORD: 'secret' }))
      .toEqual({ host: '127.0.0.1', port: 8332, user: 'x15', pass: 'secret', timeout: 60000 });
    expect(rpcFromEnv({ X15_RPC_HOST: '127.0.0.1', X15_RPC_PORT: '8332', X15_RPC_COOKIE: '/var/lib/x15.cookie' }))
      .toEqual({ host: '127.0.0.1', port: 8332, cookie: '/var/lib/x15.cookie', timeout: 60000 });
  });

  it('refuses to start without host, port or credentials', () => {
    expect(() => rpcFromEnv({ X15_RPC_PORT: '8332', X15_RPC_COOKIE: '/c' })).toThrow('X15_RPC_HOST and X15_RPC_PORT are required');
    expect(() => rpcFromEnv({ X15_RPC_HOST: 'h', X15_RPC_PORT: '8332', X15_RPC_USER: 'x15' })).toThrow('either X15_RPC_USER with X15_RPC_PASSWORD or X15_RPC_COOKIE is required');
  });
});

// Mapping X-15: ord indexes no inscription below 767430 on mainnet (chain.rs:46-54).
// ordpool's parser checks no height; the scan of 709632..767429 on 2026-12-09
// found no envelope there (positive control 767430: 6fb976ab..i0), so both
// agree on mainnet. The block statistics start at the same height.
describe('first inscription height (mapping X-15)', () => {
  it('X-15: the statistics gate starts where ord starts, 767430 on mainnet', () => {
    expect(getFirstInscriptionHeight('mainnet')).toBe(767430);
  });
});
