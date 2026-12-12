const PROXY_CONFIG = require('./proxy.conf');

const addApiKeyHeader = (proxyReq) => {
  if (process.env.MEMPOOL_CI_API_KEY) {
    proxyReq.setHeader('X-Mempool-Auth', process.env.MEMPOOL_CI_API_KEY);
  }
};

PROXY_CONFIG.forEach((entry) => {
  const mempoolHostname = process.env.MEMPOOL_HOSTNAME
    ? process.env.MEMPOOL_HOSTNAME
    // HACK -- Ordpool: our own API instead of mempool.space (HQ CLAUDE.md, never call mempool.space); upstream: : 'mempool.space';
    : 'api.ordpool.space';

  const liquidHostname = process.env.LIQUID_HOSTNAME
    ? process.env.LIQUID_HOSTNAME
    : 'liquid.network';

  // HACK -- Ordpool: our own API instead of mempool.space (HQ CLAUDE.md, never call mempool.space); upstream: entry.target = entry.target.replace('mempool.space', mempoolHostname);
  entry.target = entry.target.replace('api.ordpool.space', mempoolHostname);
  entry.target = entry.target.replace('liquid.network', liquidHostname);

  if (entry.onProxyReq) {
    const originalProxyReq = entry.onProxyReq;
    entry.onProxyReq = (proxyReq, req, res) => {
      originalProxyReq(proxyReq, req, res);
      if (process.env.MEMPOOL_CI_API_KEY) {
        proxyReq.setHeader('X-Mempool-Auth', process.env.MEMPOOL_CI_API_KEY);
      }
    };
  } else {
    entry.onProxyReq = addApiKeyHeader;
  }
});

module.exports = PROXY_CONFIG;
