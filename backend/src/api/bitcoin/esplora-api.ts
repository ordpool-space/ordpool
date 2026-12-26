import config from '../../config';
import axios, { isAxiosError } from 'axios';
import { isAddressRoute, isShCreatesCapRefusal, logShCreatesFallback } from '../_ordpool/sh-creates-fallback';
import { fetchForCaller } from '../_ordpool/visitor-work'; // HACK -- Ordpool
import { assertEsploraReady, closeEsploraGateOnSocketGone, EsploraNotReadyError } from '../_ordpool/rbitcoin-readiness';
import http from 'http';
import https from 'https';
import { AbstractBitcoinApi, HealthCheckHost } from './bitcoin-api-abstract-factory';
import { IEsploraApi } from './esplora-api.interface';
import logger from '../../logger';
import { Common } from '../common';
import { SubmitPackageResult, TestMempoolAcceptResult } from './bitcoin-api.interface';
import os from 'os';
import { bitcoinCoreApi } from './bitcoin-api-factory';

// HACK -- Ordpool: largest `limit` of /address/:a/txs/summary, rbitcoin's
// HISTORY_SUMMARY_MAX_LIMIT (crates/rbitcoin-esplora/src/handlers.rs, 400 above
// it), which is mempool/electrs' summary length (--rest-default-max-address-summary-txs 5000).
export const ADDRESS_SUMMARY_MAX_LIMIT = 5000;

interface FailoverHost {
  host: string,
  rtts: number[],
  rtt: number,
  timedOut?: boolean,
  failures: number,
  latestHeight?: number,
  socket?: boolean,
  outOfSync?: boolean,
  unreachable?: boolean,
  preferred?: boolean,
  checked: boolean,
  lastChecked?: number,
  publicDomain: string,
  hashes: {
    frontend?: string,
    hybrid?: string,
    backend?: string,
    electrs?: string,
    ssr?: string,
    core?: string,
    os?: string,
    lastUpdated: number,
  },
  liquidAudit?: {
    pegRatio: number,
    bitcoinLastBlockUpdate: number,
    liquidLastBlockUpdate: number,
  }
}

class FailoverRouter {
  activeHost: FailoverHost;
  fallbackHost: FailoverHost;
  maxSlippage: number = config.ESPLORA.MAX_BEHIND_TIP ?? (Common.isLiquid() ? 8 : 2);
  maxHeight: number = 0;
  hosts: FailoverHost[];
  multihost: boolean;
  gitHashInterval: number = 60000; // 1 minute
  pollInterval: number = 60000; // 1 minute
  pollTimer: NodeJS.Timeout | null = null;
  pollConnection = axios.create();
  localHostname: string = 'localhost';
  requestConnection = axios.create({
    httpAgent: new http.Agent({ keepAlive: true })
  });

  constructor() {
    try {
      this.localHostname = os.hostname();
    } catch (e) {
      logger.warn('Failed to set local hostname, using "localhost"');
    }
    // setup list of hosts
    this.hosts = (config.ESPLORA.FALLBACK || []).map(domain => {
      return {
        host: domain,
        checked: false,
        rtts: [],
        rtt: Infinity,
        failures: 0,
        publicDomain: 'https://' + this.extractPublicDomain(domain),
        hashes: {
          lastUpdated: 0,
        },
      };
    });
    this.activeHost = {
      host: config.ESPLORA.UNIX_SOCKET_PATH || config.ESPLORA.REST_API_URL,
      rtts: [],
      rtt: 0,
      failures: 0,
      socket: !!config.ESPLORA.UNIX_SOCKET_PATH,
      preferred: true,
      checked: false,
      publicDomain: `http://${this.localHostname}`,
      hashes: {
        lastUpdated: 0,
      },
    };
    this.fallbackHost = this.activeHost;
    this.hosts.unshift(this.activeHost);
    this.multihost = this.hosts.length > 1;
  }

  public startHealthChecks(): void {
    // use axios interceptors to measure request rtt
    this.pollConnection.interceptors.request.use((config) => {
      config['meta'] = { startTime: Date.now() };
      return config;
    });
    this.pollConnection.interceptors.response.use((response) => {
      response.config['meta'].rtt = Date.now() - response.config['meta'].startTime;
      return response;
    });

    if (this.multihost) {
      void this.pollHosts();
    }
  }

  // start polling hosts to measure availability & rtt
  /** @asyncSafe */
  private async pollHosts(): Promise<void> {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
    }

    const start = Date.now();

    // update rtts & sync status
    for (const host of this.hosts) {
      try {
        const result = await (host.socket
          ? this.pollConnection.get<number>('http://api/blocks/tip/height', { socketPath: host.host, timeout: config.ESPLORA.FALLBACK_TIMEOUT })
          : this.pollConnection.get<number>(host.host + '/blocks/tip/height', { timeout: config.ESPLORA.FALLBACK_TIMEOUT })
        );
        if (result) {
          const height = result.data;
          host.latestHeight = height;
          this.maxHeight = Math.max(height || 0, ...this.hosts.map(h => (!(h.unreachable || h.timedOut || h.outOfSync) ? h.latestHeight || 0 : 0)));
          const rtt = result.config['meta'].rtt;
          host.rtts.unshift(rtt);
          host.rtts = host.rtts.slice(0, 5);
          host.rtt = host.rtts.reduce((acc, l) => acc + l, 0) / host.rtts.length;
          if (height == null || isNaN(height) || (this.maxHeight - height > this.maxSlippage)) {
            host.outOfSync = true;
          } else {
            host.outOfSync = false;
          }
          host.unreachable = false;

          // update esplora git hash using the x-powered-by header from the height check
          const poweredBy = result.headers['x-powered-by'];
          if (poweredBy) {
            const match = poweredBy.match(/([a-fA-F0-9]{5,40})/);
            if (match && match[1]?.length) {
              host.hashes.electrs = match[1];
            }
          }

          await this.$updateLiquidAudit(host);

          // Check front and backend git hashes less often
          if (Date.now() - host.hashes.lastUpdated > this.gitHashInterval) {
            await Promise.all([
              this.$updateFrontendGitHash(host),
              this.$updateBackendVersions(host),
              this.$updateSSRGitHash(host),
              config.MEMPOOL.OFFICIAL ? this.$updateHybridGitHash(host) : Promise.resolve(),
            ]);
            host.hashes.lastUpdated = Date.now();
          }
        } else {
          host.outOfSync = true;
          host.unreachable = true;
          host.rtts = [];
          host.rtt = Infinity;
        }
        host.timedOut = false;
      } catch (e) {
        host.outOfSync = true;
        host.unreachable = true;
        host.rtts = [];
        host.rtt = Infinity;
        if (isAxiosError(e) && (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT')) {
          host.timedOut = true;
        } else {
          host.timedOut = false;
        }
      }
      host.checked = true;
      host.lastChecked = Date.now();

      const rankOrder = this.sortHosts();
      // switch if the current host is out of sync or significantly slower than the next best alternative
      if (this.activeHost.outOfSync || this.activeHost.unreachable || (this.activeHost !== rankOrder[0] && rankOrder[0].preferred) || (!this.activeHost.preferred && this.activeHost.rtt > (rankOrder[0].rtt * 2) + 50)) {
        if (this.activeHost.unreachable) {
          logger.warn(`🚨🚨🚨 Unable to reach ${this.activeHost.host}, failing over to next best alternative 🚨🚨🚨`);
        } else if (this.activeHost.outOfSync) {
          logger.warn(`🚨🚨🚨 ${this.activeHost.host} has fallen behind, failing over to next best alternative 🚨🚨🚨`);
        } else {
          logger.debug(`🛠️ ${this.activeHost.host} is no longer the best esplora host 🛠️`);
        }
        this.electHost();
      }
      await Common.sleep$(50);
    }

    const rankOrder = this.updateFallback();
    logger.debug(`Tomahawk ranking:\n${rankOrder.map((host, index) => this.formatRanking(index, host, this.activeHost, this.maxHeight)).join('\n')}`);

    const elapsed = Date.now() - start;

    this.pollTimer = setTimeout(() => { void this.pollHosts(); }, Math.max(1, this.pollInterval - elapsed));
  }

  private formatRanking(index: number, host: FailoverHost, active: FailoverHost, maxHeight: number): string {
    const heightStatus = !host.checked ? '⏳' : (host.outOfSync ? '🚫' : (host.latestHeight && host.latestHeight < maxHeight ? '🟧' : '✅'));
    return `${host === active ? '⭐️' : '  '} ${host.rtt < Infinity ? Math.round(host.rtt).toString().padStart(5, ' ') + 'ms' : (host.timedOut ? '  ⌛️💥 ' : '    -  ')} ${!host.checked ? '⏳' : (host.unreachable ? '🔥' : '✅')} | block: ${host.latestHeight || '??????'} ${heightStatus} | ${host.host} ${host === active ? '⭐️' : '  '}`;
  }

  private updateFallback(): FailoverHost[] {
    const rankOrder = this.sortHosts();
    if (rankOrder.length > 1 && rankOrder[0] === this.activeHost) {
      this.fallbackHost = rankOrder[1];
    } else {
      this.fallbackHost = rankOrder[0];
    }
    return rankOrder;
  }

  // sort hosts by connection quality, and update default fallback
  public sortHosts(): FailoverHost[] {
    // sort by connection quality
    return this.hosts.slice().sort((a, b) => {
      if ((a.unreachable || a.outOfSync) === (b.unreachable || b.outOfSync)) {
        if  (a.preferred === b.preferred) {
          // lower rtt is best
          return a.rtt - b.rtt;
        } else { // unless we have a preferred host
          return a.preferred ? -1 : 1;
        }
      } else { // or the host is out of sync
        return (a.unreachable || a.outOfSync) ? 1 : -1;
      }
    });
  }

  // depose the active host and choose the next best replacement
  private electHost(): void {
    this.activeHost.failures = 0;
    const rankOrder = this.sortHosts();
    this.activeHost = rankOrder[0];
    logger.warn(`Switching esplora host to ${this.activeHost.host}`);
  }

  private addFailure(host: FailoverHost): FailoverHost {
    host.failures++;
    if (host.failures > 5 && this.multihost) {
      logger.warn(`🚨🚨🚨 Too many esplora failures on ${this.activeHost.host}, falling back to next best alternative 🚨🚨🚨`);
      this.activeHost.unreachable = true;
      this.electHost();
      return this.activeHost;
    } else {
      return this.fallbackHost;
    }
  }

  // methods for retrieving git hashes by host
  private async $updateFrontendGitHash(host: FailoverHost): Promise<void> {
    try {
      const url = `${host.publicDomain}/resources/config.js`;
      const response = await this.pollConnection.get<string>(
        url, {
          timeout: config.ESPLORA.FALLBACK_TIMEOUT,
          headers: Common.isLiquid() ? { 'Host': 'liquid.network' } : undefined
        }
      );
      const match = response.data.match(/GIT_COMMIT_HASH\s*=\s*['"](.*?)['"]/);
      if (match && match[1]?.length) {
        host.hashes.frontend = match[1];
      }
      const hybridMatch = response.data.match(/GIT_COMMIT_HASH_MEMPOOL_SPACE\s*=\s*['"](.*?)['"]/);
      if (hybridMatch && hybridMatch[1]?.length) {
        host.hashes.hybrid = hybridMatch[1];
      }
    } catch (e) {
      // failed to get frontend build hash - do nothing
    }
  }

  private async $updateHybridGitHash(host: FailoverHost): Promise<void> {
    try {
      const response: string = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: host.publicDomain.replace('https://', '').replace('http://', ''),
          port: 443,
          path: '/en-US/resources/config.js',
          method: 'GET',
          headers: {
            'Host': Common.isLiquid() ? 'liquid.network' : 'mempool.space'
          },
          timeout: config.ESPLORA.FALLBACK_TIMEOUT,
        }, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            if (res.statusCode === 200) {
              resolve(data);
            } else {
              reject(new Error(`Failed to get hybrid git hash: ${res.statusCode}`));
            }
          });
        });
        req.on('error', (e) => {
          reject(e);
        });
        req.end();
      });
      const match = response.match(/GIT_COMMIT_HASH_MEMPOOL_SPACE\s*=\s*['"](.*?)['"]/);
      if (match && match[1]?.length) {
        host.hashes.hybrid = match[1];
      }
    } catch (e) {
      // failed to get frontend build hash - do nothing
    }
  }

  private async $updateBackendVersions(host: FailoverHost): Promise<void> {
    try {
      const url = `${host.publicDomain}/api/v1/backend-info`;
      const response = await this.pollConnection.get<any>(
        url, {
          timeout: config.ESPLORA.FALLBACK_TIMEOUT,
          headers: Common.isLiquid() ? { 'Host': 'liquid.network' } : undefined
        }
      );
      if (response.data?.gitCommit) {
        host.hashes.backend = response.data.gitCommit;
      }
      if (response.data?.coreVersion) {
        host.hashes.core = response.data.coreVersion;
      }
      if (response.data?.osVersion) {
        host.hashes.os = response.data.osVersion;
      }
    } catch (e) {
      // failed to get backend build hash - do nothing
    }
  }

  private async $updateSSRGitHash(host: FailoverHost): Promise<void> {
    try {
      const url = `${host.publicDomain}/ssr/api/status`;
      const response = await this.pollConnection.get<any>(
        url, {
          timeout: config.ESPLORA.FALLBACK_TIMEOUT,
          headers: Common.isLiquid() ? { 'Host': 'liquid.network' } : undefined
        }
      );
      if (response.data?.gitHash) {
        host.hashes.ssr = response.data.gitHash;
      }
    } catch (e) {
      // failed to get ssr build hash - do nothing
    }
  }

  private async $updateLiquidAudit(host: FailoverHost): Promise<void> {
    if (config.MEMPOOL.NETWORK !== 'liquid') {
      return;
    }
    try {
      const [reservesResponse, pegsResponse] = await Promise.all([
        this.pollConnection.get<any>(
          `${host.publicDomain}/api/v1/liquid/reserves`, {
            timeout: config.ESPLORA.FALLBACK_TIMEOUT,
            headers: { 'Host': 'liquid.network' }
          }
        ),
        this.pollConnection.get<any>(
          `${host.publicDomain}/api/v1/liquid/pegs`, {
            timeout: config.ESPLORA.FALLBACK_TIMEOUT,
            headers: { 'Host': 'liquid.network' }
          }
        ),
      ]);

      const reservesAmount = Number(reservesResponse.data?.amount);
      const pegsAmount = Number(pegsResponse.data?.amount);
      const bitcoinLastBlockUpdate = Number(reservesResponse.data?.lastBlockUpdate);
      const liquidLastBlockUpdate = Number(pegsResponse.data?.lastBlockUpdate);

      if (Number.isFinite(reservesAmount) && Number.isFinite(pegsAmount) && Number.isFinite(bitcoinLastBlockUpdate) && Number.isFinite(liquidLastBlockUpdate) && pegsAmount > 0) {
        host.liquidAudit = {
          pegRatio: (reservesAmount / pegsAmount) * 100,
          bitcoinLastBlockUpdate,
          liquidLastBlockUpdate,
        };
      }
    } catch (e) {
      // failed to get liquid audit values - do nothing
    }
  }

  // returns the public mempool domain corresponding to an esplora server url
  // (a bit of a hack to avoid manually specifying frontend & backend URLs for each esplora server)
  private extractPublicDomain(url: string): string {
    // force the url to start with a valid protocol
    const urlWithProtocol = url.startsWith('http') ? url : `https://${url}`;
    // parse as URL and extract the hostname
    try {
      const parsed = new URL(urlWithProtocol);
      return parsed.hostname;
    } catch (e) {
      // fallback to the original url
      return url;
    }
  }

  private async $query<T>(method: 'get'| 'post', path, data: any, responseType = 'json', host = this.activeHost, retry: boolean = true): Promise<T> {
    let axiosConfig;
    let url;
    if (host.socket) {
      // HACK -- Ordpool: nothing is asked of rbitcoin before its /readyz is ok
      // (rbitcoin-readiness.ts); the caller gets EsploraNotReadyError and retries.
      assertEsploraReady();
      axiosConfig = { socketPath: host.host, timeout: config.ESPLORA.REQUEST_TIMEOUT, responseType };
      url = 'http://api' + path;
    } else {
      axiosConfig = { timeout: config.ESPLORA.REQUEST_TIMEOUT, responseType };
      url = host.host + path;
    }
    if (data?.params) {
      axiosConfig.params = data.params;
    }
    // HACK -- Ordpool: a request for a visitor has a total duration (visitor-work.ts)
    return fetchForCaller((signal) => method === 'post'
        ? this.requestConnection.post<T>(url, data, { ...axiosConfig, signal })
        : this.requestConnection.get<T>(url, { ...axiosConfig, signal })
    ).then((response) => { host.failures = Math.max(0, host.failures - 1); return response.data; })
      .catch((e) => {
        // HACK -- Ordpool: no server on rbitcoin's socket (a restart) closes the
        // readiness gate at once; the caller gets EsploraNotReadyError as for a
        // closed gate, and it counts as no host failure.
        if (host.socket && closeEsploraGateOnSocketGone(e)) {
          throw new EsploraNotReadyError();
        }
        // HACK -- Ordpool: rbitcoin's `--max-sh-creates` refusal is not a host
        // failure. With `ESPLORA.SH_CREATES_FALLBACK_URL` set, that one request
        // goes there over TCP (see `sh-creates-fallback.ts`); without it the
        // refusal is thrown to the caller as it is.
        const shFallbackUrl = config.ESPLORA.SH_CREATES_FALLBACK_URL;
        if (host.socket && shFallbackUrl && method === 'get' && isAddressRoute(path) && isShCreatesCapRefusal(e?.response?.status, e?.response?.data)) {
          logShCreatesFallback('esplora-api', path);
          return fetchForCaller((signal) => this.requestConnection.get<T>(shFallbackUrl.replace(/\/+$/, '') + path, { ...axiosConfig, socketPath: undefined, signal }))
            .then((response) => response.data);
        }
        if (host.socket && isShCreatesCapRefusal(e?.response?.status, e?.response?.data)) {
          throw e;
        }
        // HACK -- Ordpool: a request cut off for its visitor says nothing about the
        // host; one the host leaves unanswered runs into REQUEST_TIMEOUT and counts.
        if (e?.code === 'ERR_CANCELED') {
          logger.warn(`esplora request cut off ${host.host}${path}`);
          throw e;
        }
        let fallbackHost = this.fallbackHost;
        if (e?.response?.status !== 404) {
          logger.warn(`esplora request failed ${e?.response?.status} ${host.host}${path}`);
          logger.warn(e instanceof Error ? e.message : e);
          fallbackHost = this.addFailure(host);
        }
        if (retry && e?.code === 'ECONNREFUSED' && this.multihost) {
          // Retry immediately
          return this.$query(method, path, data, responseType, fallbackHost, false);
        } else {
          throw e;
        }
      });
  }

  public async $get<T>(path, responseType = 'json', params: any = null): Promise<T> {
    return this.$query<T>('get', path, params ? { params } : null, responseType);
  }

  public async $post<T>(path, data: any, responseType = 'json'): Promise<T> {
    return this.$query<T>('post', path, data, responseType);
  }
}

class ElectrsApi implements AbstractBitcoinApi {
  private failoverRouter = new FailoverRouter();

  $getRawMempool(): Promise<IEsploraApi.Transaction['txid'][]> {
    return this.failoverRouter.$get<IEsploraApi.Transaction['txid'][]>('/mempool/txids');
  }

  $getRawTransaction(txId: string): Promise<IEsploraApi.Transaction> {
    return this.failoverRouter.$get<IEsploraApi.Transaction>('/tx/' + txId);
  }

  async $getRawTransactions(txids: string[]): Promise<IEsploraApi.Transaction[]> {
    return this.failoverRouter.$post<IEsploraApi.Transaction[]>('/internal/txs', txids, 'json');
  }

  async $getMempoolTransactions(txids: string[]): Promise<IEsploraApi.Transaction[]> {
    return this.failoverRouter.$post<IEsploraApi.Transaction[]>('/internal/mempool/txs', txids, 'json');
  }

  async $getAllMempoolTransactions(lastSeenTxid?: string, max_txs?: number): Promise<IEsploraApi.Transaction[]> {
    return this.failoverRouter.$get<IEsploraApi.Transaction[]>('/internal/mempool/txs' + (lastSeenTxid ? '/' + lastSeenTxid : ''), 'json', max_txs ? { max_txs } : null);
  }

  $getTransactionHex(txId: string): Promise<string> {
    return this.failoverRouter.$get<string>('/tx/' + txId + '/hex');
  }

  $getTransactionMerkleProof(txId: string): Promise<IEsploraApi.MerkleProof> {
    return this.failoverRouter.$get<IEsploraApi.MerkleProof>('/tx/' + txId + '/merkle-proof');
  }

  $getBlockHeightTip(): Promise<number> {
    return this.failoverRouter.$get<number>('/blocks/tip/height');
  }

  $getBlockHashTip(): Promise<string> {
    return this.failoverRouter.$get<string>('/blocks/tip/hash');
  }

  /** @asyncUnsafe */
  async $getTxIdsForBlock(hash: string, fallbackToCore = false): Promise<string[]> {
    try {
      const txids = await this.failoverRouter.$get<string[]>('/block/' + hash + '/txids');
      return txids;
    } catch (e) {
      if (fallbackToCore && isAxiosError(e) && e.response?.status === 404) {
        // might be a stale block, see if Core has it?
        const coreBlock = await bitcoinCoreApi.$getBlock(hash);
        if (coreBlock?.stale) {
          return bitcoinCoreApi.$getTxIdsForBlock(hash);
        }
      }
      throw e;
    }
  }

  /** @asyncUnsafe */
  async $getTxsForBlock(hash: string, fallbackToCore = false): Promise<IEsploraApi.Transaction[]> {
    try {
      const txs = await this.failoverRouter.$get<IEsploraApi.Transaction[]>('/internal/block/' + hash + '/txs');
      // HACK -- Ordpool: electrs in lightmode answers a block outside its best
      // chain with 200 and silently drops transactions it cannot look up
      // (observed: stale block 971345, 5749 of 5789 txs). Every transaction of
      // such a block carries `status.confirmed: false`, so only then is the
      // header asked for its transaction count; an answer short of it is
      // replaced by Core's `getblock <hash> 2`, which has them all. Without
      // this the missing ones are fetched by txid, which Core cannot do for a
      // transaction outside the active chain, and the stale block never indexes.
      if (fallbackToCore && txs.length > 0 && txs[0].status?.confirmed === false) {
        const coreBlock = await bitcoinCoreApi.$getBlock(hash);
        if (coreBlock?.stale && txs.length < coreBlock.tx_count) {
          logger.debug(`electrs returned ${txs.length} of ${coreBlock.tx_count} txs for stale block ${hash}, reading the block from Core`);
          return bitcoinCoreApi.$getTxsForBlock(hash);
        }
      }
      return txs;
    } catch (e) {
      if (fallbackToCore && isAxiosError(e) && e.response?.status === 404) {
        // might be a stale block, see if Core has it?
        const coreBlock = await bitcoinCoreApi.$getBlock(hash);
        if (coreBlock?.stale) {
          return bitcoinCoreApi.$getTxsForBlock(hash);
        }
      }
      throw e;
    }
  }

  $getBlockHash(height: number): Promise<string> {
    return this.failoverRouter.$get<string>('/block-height/' + height);
  }

  $getBlockHeader(hash: string): Promise<string> {
    return this.failoverRouter.$get<string>('/block/' + hash + '/header');
  }

  $getBlock(hash: string): Promise<IEsploraApi.Block> {
    return this.failoverRouter.$get<IEsploraApi.Block>('/block/' + hash);
  }

  $getRawBlock(hash: string): Promise<Buffer> {
    return this.failoverRouter.$get<any>('/block/' + hash + '/raw', 'arraybuffer')
      .then((response) => { return Buffer.from(response.data); });
  }

  $getAddress(address: string): Promise<IEsploraApi.Address> {
    return this.failoverRouter.$get<IEsploraApi.Address>('/address/' + address);
  }

  $getAddressTransactions(address: string, txId?: string): Promise<IEsploraApi.Transaction[]> {
    throw new Error('Method getAddressTransactions not implemented.');
  }

  $getAddressUtxos(address: string): Promise<IEsploraApi.UTXO[]> {
    return this.failoverRouter.$get<IEsploraApi.UTXO[]>('/address/' + address + '/utxo');
  }

  $getScriptHash(scripthash: string): Promise<IEsploraApi.ScriptHash> {
    throw new Error('Method getScriptHash not implemented.');
  }

  $getScriptHashTransactions(scripthash: string, txId?: string): Promise<IEsploraApi.Transaction[]> {
    throw new Error('Method getScriptHashTransactions not implemented.');
  }

  $getScriptHashUtxos(scripthash: string): Promise<IEsploraApi.UTXO[]> {
    throw new Error('Method getScriptHashUtxos not implemented.');
  }

  $getAddressPrefix(prefix: string): string[] {
    throw new Error('Method not implemented.');
  }

  $sendRawTransaction(rawTransaction: string): Promise<string> {
    throw new Error('Method not implemented.');
  }

  $testMempoolAccept(rawTransactions: string[], maxfeerate?: number): Promise<TestMempoolAcceptResult[]> {
    throw new Error('Method not implemented.');
  }

  $submitPackage(rawTransactions: string[]): Promise<SubmitPackageResult> {
    throw new Error('Method not implemented.');
  }

  $getOutspend(txId: string, vout: number): Promise<IEsploraApi.Outspend> {
    return this.failoverRouter.$get<IEsploraApi.Outspend>('/tx/' + txId + '/outspend/' + vout);
  }

  $getOutspends(txId: string): Promise<IEsploraApi.Outspend[]> {
    return this.failoverRouter.$get<IEsploraApi.Outspend[]>('/tx/' + txId + '/outspends');
  }

  async $getBatchedOutspends(txids: string[]): Promise<IEsploraApi.Outspend[][]> {
    throw new Error('Method not implemented.');
  }

  async $getBatchedOutspendsInternal(txids: string[]): Promise<IEsploraApi.Outspend[][]> {
    return this.failoverRouter.$post<IEsploraApi.Outspend[][]>('/internal/txs/outspends/by-txid', txids, 'json');
  }

  async $getOutSpendsByOutpoint(outpoints: { txid: string, vout: number }[]): Promise<IEsploraApi.Outspend[]> {
    return this.failoverRouter.$post<IEsploraApi.Outspend[]>('/internal/txs/outspends/by-outpoint', outpoints.map(out => `${out.txid}:${out.vout}`), 'json');
  }

  /** @asyncUnsafe */
  async $getCoinbaseTx(blockhash: string): Promise<IEsploraApi.Transaction> {
    const txid = await this.failoverRouter.$get<string>(`/block/${blockhash}/txid/0`);
    return this.failoverRouter.$get<IEsploraApi.Transaction>('/tx/' + txid);
  }

  // HACK -- Ordpool: the caller states the rows it needs; rbitcoin answers 25 without `limit`
  async $getAddressTransactionSummary(address: string, limit: number): Promise<IEsploraApi.AddressTxSummary[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > ADDRESS_SUMMARY_MAX_LIMIT) {
      throw new RangeError(`summary limit must be an integer from 1 to ${ADDRESS_SUMMARY_MAX_LIMIT}, got ${limit}`);
    }
    return this.failoverRouter.$get<IEsploraApi.AddressTxSummary[]>('/address/' + address + '/txs/summary?limit=' + limit);
  }

  public startHealthChecks(): void {
    this.failoverRouter.startHealthChecks();
  }

  public getHealthStatus(): HealthCheckHost[] {
    if (config.MEMPOOL.OFFICIAL) {
      return this.failoverRouter.sortHosts().map(host => ({
        host: host.host,
        active: host === this.failoverRouter.activeHost,
        rtt: host.rtt,
        latestHeight: host.latestHeight || 0,
        socket: !!host.socket,
        outOfSync: !!host.outOfSync,
        unreachable: !!host.unreachable,
        checked: !!host.checked,
        lastChecked: host.lastChecked || 0,
        hashes: host.hashes,
        ...(config.MEMPOOL.NETWORK === 'liquid' ? { liquidAudit: host.liquidAudit } : {}),
      }));
    } else {
      return [];
    }
  }
}

export default ElectrsApi;
