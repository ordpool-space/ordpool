// HACK -- Ordpool: defaults of config ESPLORA_PROXY (api/_ordpool/esplora-proxy-limits.ts).
// Global counts follow rbitcoin's capacity (15 store-read permits, one heavy
// lane); per client a small share; waits of 5 s (tx, block) and 10 s.
// Imported by config.ts; test config mocks spread it.
export const ESPLORA_PROXY_DEFAULTS = {
  'ADDRESS_CONCURRENCY': 8,
  'ADDRESS_PER_CLIENT': 2,
  'ADDRESS_MAX_WAIT_MS': 10000,
  'TX_CONCURRENCY': 64,
  'TX_PER_CLIENT': 4,
  'TX_MAX_WAIT_MS': 5000,
  'BLOCK_CONCURRENCY': 32,
  'BLOCK_PER_CLIENT': 4,
  'BLOCK_MAX_WAIT_MS': 5000,
  'BROADCAST_CONCURRENCY': 8,
  'BROADCAST_PER_CLIENT': 2,
  'BROADCAST_MAX_WAIT_MS': 10000,
  'MAX_QUEUE': 1000,
  'RETRY_AFTER_S': 5,
  'UPSTREAM_TIMEOUT_MS': 15000,
  'STATS_LOG_INTERVAL_MS': 300000,
};
