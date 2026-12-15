import { restApiDocsData } from './api-docs-data';

/**
 * The API docs list only endpoints api.ordpool.space answers. Each fragment
 * below answered 404, or null / [] for every input, when every documented
 * mainnet GET endpoint was called once against api.ordpool.space on
 * 2026-12-09; their entries are commented out with HACK markers.
 */
const NOT_SERVED = [
  // 404
  'get-address-transactions-chain', 'get-block-raw', 'get-block-status', 'get-block-tip-height', 'get-block-tip-hash',
  'get-block-transaction-ids', 'get-block-transactions', 'get-blocks', 'get-blocks-bulk', 'get-mempool',
  'get-mempool-transaction-ids', 'get-mempool-recent', 'get-transaction-merkleblock-proof', 'get-transaction-merkle-proof',
  'get-transaction-outspends', 'get-transaction-raw',
  // block audits off
  'get-block-predictions', 'get-block-audit-score', 'get-blocks-audit-scores', 'get-block-audit-summary',
  // mining pool details off
  'get-mining-pool', 'get-mining-pool-hashrate', 'get-mining-pool-blocks',
];

interface DocItem { type: string; category?: string; fragment?: string; showConditions?: string[]; options?: { officialOnly?: boolean } }

/** What the docs page shows for mainnet on a non-official instance. */
const mainnetItems = (restApiDocsData as DocItem[])
  .filter((item) => (item.showConditions ?? []).includes('') && !item.options?.officialOnly);

describe('API docs on ordpool', () => {
  it('lists none of the endpoints api.ordpool.space does not serve', () => {
    const shown = new Set(mainnetItems.map((item) => item.fragment));
    expect(NOT_SERVED.filter((fragment) => shown.has(fragment))).toEqual([]);
  });

  it('has no lightning section', () => {
    expect(mainnetItems.filter((item) => item.category === 'lightning').map((item) => item.fragment)).toEqual([]);
  });

  it('keeps the endpoints that work', () => {
    const shown = new Set(mainnetItems.map((item) => item.fragment));
    for (const fragment of ['get-address', 'get-block', 'get-transaction', 'get-recommended-fees', 'get-mining-pools']) {
      expect(shown.has(fragment)).toBe(true);
    }
  });
});
