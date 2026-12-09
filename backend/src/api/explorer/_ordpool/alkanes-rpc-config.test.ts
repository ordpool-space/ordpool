jest.mock('fs', () => ({ ...jest.requireActual('fs'), readFileSync: () => { throw new Error('ENOENT: no alkanes-rpc.json'); } }));

import { getAlkanesRpcConfig } from './alkanes-rpc-config';

/**
 * Mapping ALK-11 (B-59), a deliberate deviation recorded by the maintainer's
 * decision: Alkanes names and symbols come from two public JSON-RPC endpoints
 * we do not run. An own source would mean running an Alkanes indexer; until
 * that is decided, this pins where the metadata comes from.
 */
describe('Alkanes metadata source (mapping ALK-11)', () => {
  it('ALK-11: without a config file the metadata comes from subfrost and sandshrew', () => {
    expect(getAlkanesRpcConfig().urls).toEqual([
      'https://mainnet.subfrost.io/v4/jsonrpc',
      'https://mainnet.sandshrew.io/v2/lasereyes',
    ]);
  });
});
