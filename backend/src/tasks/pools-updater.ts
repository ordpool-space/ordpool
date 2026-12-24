import axios, { AxiosResponse } from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import poolsParser from '../api/pools-parser';
import config from '../config';
import DB from '../database';
import backendInfo from '../api/backend-info';
import logger from '../logger';
import { SocksProxyAgent } from 'socks-proxy-agent';
import * as https from 'https';
import { Common } from '../api/common';
import { PoolConnection } from 'mysql2/promise';
import BlocksRepository from '../repositories/BlocksRepository';
import { usablePools } from './_ordpool/usable-pools'; // HACK -- Ordpool

/**
 * Maintain the most recent version of pools-v2.json
 */
class PoolsUpdater {
  tag = 'PoolsUpdater';

  lastRun: number = 0;
  currentSha: string | null = null;
  recheck: { sha: string, fromHeight: number } | null = null;
  poolsUrl: string = config.MEMPOOL.POOLS_JSON_URL;
  treeUrl: string = config.MEMPOOL.POOLS_JSON_TREE_URL;

  /**
   * HACK -- Ordpool: load the bundled pools-v2.json. The file ships
   * alongside the compiled JS at dist/tasks/_ordpool/pools-v2.json
   * (copied by the create-resources script in package.json).
   *
   * The bundled file is the only source of pool definitions; upstream's
   * live fetch (updatePoolsJson) and periodic refresh ($startService)
   * are neutralised at the call sites in index.ts. New pool data arrives
   * via .github/workflows/refresh-pools-v2.yml pushing an updated
   * bundle, which deploys on the next regular build. The same workflow
   * also syncs pool icons (SVG logos at frontend/src/resources/mining-pools/)
   * from upstream mempool/mining-pool-logos -- adds new logos and updates
   * changed ones, but never deletes (old logos stay even if upstream
   * removes them, preserving history of retired pools). The build-time
   * fetch in frontend/sync-assets.js is disabled for the same reason
   * the JSON is bundled: builds shouldn't depend on GitHub availability.
   *
   * currentSha is left at its default null -- blocks.definition_hash is
   * nullable, so block inserts succeed; we just don't tag block rows
   * with a pools-list version.
   */
  public async loadBundledPools(): Promise<void> {
    const bundlePath = path.join(__dirname, '_ordpool', 'pools-v2.json');
    const raw = fs.readFileSync(bundlePath, 'utf8');
    const json = JSON.parse(raw);
    poolsParser.setMiningPools(usablePools(json));
    if (config.DATABASE.ENABLED === true) {
      // The in-memory blocks are still empty here (index.ts loads the block
      // caches afterwards), so a changed definition needs no recheck of them:
      // migratePoolsJson makes the next cache load skip the cached blocks.
      const connection = await (await DB.getPool()).getConnection();
      try {
        await connection.beginTransaction();
        await poolsParser.migratePoolsJson(connection);
        await connection.commit();
      } catch (e) {
        await connection.rollback();
        throw e;
      } finally {
        connection.release();
      }
    }
  }

  /** @asyncSafe */
  public async $startService(): Promise<void> {
    while ('Bitcoin is still alive') {
      try {
        await this.updatePoolsJson();
      } catch (e: any) {
        logger.info(`Exception ${e} in PoolsUpdater::$startService. Code: ${e.code}. Message: ${e.message}`, this.tag);
      }
      await Common.sleep$(10000);
    }
  }

  /** @asyncSafe */
  public async updatePoolsJson(): Promise<void> {
    if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) === false ||
      config.MEMPOOL.ENABLED === false
    ) {
      return;
    }

    if (this.recheck) {
      return;
    }

    const now = new Date().getTime() / 1000;
    if (now - this.lastRun < config.MEMPOOL.POOLS_UPDATE_DELAY) { // Execute the PoolsUpdate only once a week, or upon restart
      return;
    }

    this.lastRun = now;

    try {
      if (config.DATABASE.ENABLED === true) {
        this.currentSha = await this.getShaFromDb();
      }

      const githubSha = await this.fetchPoolsSha(); // Fetch pools-v2.json sha from github
      if (githubSha === null) {
        return;
      }

      logger.debug(`pools-v2.json sha | Current: ${this.currentSha} | Github: ${githubSha}`, this.tag);
      if (this.currentSha !== null && this.currentSha === githubSha) {
        return;
      }

      // See backend README for more details about the mining pools update process
      if (this.currentSha !== null && // If we don't have any mining pool, download it at least once
        config.MEMPOOL.AUTOMATIC_POOLS_UPDATE !== true && // Automatic pools update is disabled
        !process.env.npm_config_update_pools // We're not manually updating mining pool
      ) {
        logger.warn(`Updated mining pools data is available (${githubSha}) but AUTOMATIC_POOLS_UPDATE is disabled`, this.tag);
        logger.info(`You can update your mining pools using the --update-pools command flag. You may want to clear your nginx cache as well if applicable`, this.tag);
        return;
      }

      const network = config.SOCKS5PROXY.ENABLED ? 'tor' : 'clearnet';
      if (this.currentSha === null) {
        logger.info(`Downloading pools-v2.json for the first time from ${this.poolsUrl} over ${network}`, this.tag);
      } else {
        logger.warn(`pools-v2.json is outdated, fetching latest from ${this.poolsUrl} over ${network}`, this.tag);
      }
      const poolsJson = await this.query(this.poolsUrl);
      if (poolsJson === undefined) {
        return;
      }
      poolsParser.setMiningPools(poolsJson);

      if (config.DATABASE.ENABLED === false) { // Don't run db operations
        logger.info(`Mining pools-v2.json (${githubSha}) import completed (no database)`, this.tag);
        return;
      }

      const previousSha = this.currentSha;
      const recheckFromHeight = (await BlocksRepository.$mostRecentBlockHeight()) - 10;
      const connection = await (await DB.getPool()).getConnection();
      try {
        await connection.beginTransaction();
        await this.updateDBSha(githubSha, connection);
        const clearCache = await poolsParser.migratePoolsJson(connection);
        await connection.commit();
        if (clearCache) {
          this.recheck = { sha: githubSha, fromHeight: recheckFromHeight };
        }
      } catch (e) {
        logger.err(`Could not migrate mining pools, rolling back. Exception: ${JSON.stringify(e)}`, this.tag);
        this.currentSha = previousSha;
        await connection.rollback();
        await DB.query(`UPDATE blocks SET definition_hash = ? WHERE definition_hash = ? AND height >= ?`, [previousSha, githubSha, recheckFromHeight]);
        throw e;
      } finally {
        connection.release();
      }
      logger.info(`Mining pools-v2.json (${githubSha}) import completed`, this.tag);

    } catch (e) {
      // fast-forward lastRun to 10 minutes before the next scheduled update
      this.lastRun = now - Math.max(config.MEMPOOL.POOLS_UPDATE_DELAY - 600, 600);
      logger.err(`PoolsUpdater failed. Will try again in 10 minutes. Exception: ${JSON.stringify(e)}`, this.tag);
    }
  }

  /** @asyncSafe */
  public async $recheckBlocks(): Promise<void> {
    if (!this.recheck) {
      return;
    }
    try {
      await poolsParser.$refreshStaleBlocks(this.recheck.sha, this.recheck.fromHeight);
      this.recheck = null;
    } catch (e) {
      logger.err(`Could not recheck blocks after mining pools update, will retry. Reason: ${e instanceof Error ? e.message : e}`, this.tag);
    }
  }

  /**
   * Fetch our latest pools-v2.json sha from the db
   */
  private async updateDBSha(githubSha: string, connection: PoolConnection): Promise<void> {
    this.currentSha = githubSha;
    if (config.DATABASE.ENABLED === true) {
      try {
        await DB.query('DELETE FROM state where name="pools_json_sha"', undefined, 'debug', connection);
        await DB.query(`INSERT INTO state VALUES('pools_json_sha', NULL, '${githubSha}')`, undefined, 'debug', connection);
      } catch (e) {
        logger.err('Cannot save github pools-v2.json sha into the db. Reason: ' + (e instanceof Error ? e.message : e), this.tag);
        throw e;
      }
    }
  }

  /**
   * Fetch our latest pools-v2.json sha from the db
   */
  public async getShaFromDb(): Promise<string | null> {
    try {
      const [rows]: any[] = await DB.query('SELECT string FROM state WHERE name="pools_json_sha"');
      return (rows.length > 0 ? rows[0].string : null);
    } catch (e) {
      logger.err('Cannot fetch pools-v2.json sha from db. Reason: ' + (e instanceof Error ? e.message : e), this.tag);
      return null;
    }
  }

  /**
   * Fetch our latest pools-v2.json sha from github
   * @asyncUnsafe
   */
  private async fetchPoolsSha(): Promise<string | null> {
    const response = await this.query(this.treeUrl);

    if (response !== undefined) {
      for (const file of response['tree']) {
        if (file['path'] === 'pools-v2.json') {
          return file['sha'];
        }
      }
    }

    logger.err(`Cannot find "pools-v2.json" in git tree (${this.treeUrl})`, this.tag);
    return null;
  }

  /**
   * Http request wrapper
   * @asyncUnsafe
   */
  private async query(path): Promise<any[] | undefined> {
    type axiosOptions = {
      headers: {
        'User-Agent': string
      };
      timeout: number;
      httpsAgent?: https.Agent;
    };
    const axiosOptions: axiosOptions = {
      headers: {
        'User-Agent': (config.MEMPOOL.USER_AGENT === 'mempool') ? `mempool/v${backendInfo.getBackendInfo().version}` : `${config.MEMPOOL.USER_AGENT}`
      },
      timeout: config.SOCKS5PROXY.ENABLED ? 30000 : 10000
    };
    let retry = 0;

    while (retry < config.MEMPOOL.EXTERNAL_MAX_RETRY) {
      try {
        if (config.SOCKS5PROXY.ENABLED) {
          const socksOptions: any = {
            agentOptions: {
              keepAlive: true,
            },
            hostname: config.SOCKS5PROXY.HOST,
            port: config.SOCKS5PROXY.PORT
          };

          if (config.SOCKS5PROXY.USERNAME && config.SOCKS5PROXY.PASSWORD) {
            socksOptions.username = config.SOCKS5PROXY.USERNAME;
            socksOptions.password = config.SOCKS5PROXY.PASSWORD;
          } else {
            // Retry with different tor circuits https://stackoverflow.com/a/64960234
            socksOptions.username = `circuit${retry}`;
          }

          axiosOptions.httpsAgent = new SocksProxyAgent(socksOptions);
        }

        const data: AxiosResponse = await axios.get(path, axiosOptions);
        if (data.statusText === 'error' || !data.data) {
          throw new Error(`Could not fetch data from ${path}, Error: ${data.status}`);
        }
        return data.data;
      } catch (e) {
        logger.err('Could not connect to Github. Reason: ' + (e instanceof Error ? e.message : e), this.tag);
        retry++;
      }
      await Common.sleep$(config.MEMPOOL.EXTERNAL_RETRY_INTERVAL * 1000);
    }
    return undefined;
  }
}

export default new PoolsUpdater();
