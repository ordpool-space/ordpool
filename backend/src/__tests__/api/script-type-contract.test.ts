import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as path from 'path';
import { ESPLORA_SCRIPT_TYPE_CASES, scriptToAsm } from 'ordpool-parser';

import { bitcoinCoreApi } from '../../api/bitcoin/bitcoin-api-factory';
import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import bitcoinRoutes from '../../api/bitcoin/bitcoin.routes';
import { IEsploraApi } from '../../api/bitcoin/esplora-api.interface';
import { Common } from '../../api/common';
import mempool from '../../api/mempool';
import config from '../../config';
import { TransactionExtended } from '../../mempool.interfaces';

jest.mock('../../api/mempool', () => ({ __esModule: true, default: { getMempool: jest.fn(() => ({})) } }));

/**
 * A script has one type name in this backend, whichever node its transaction
 * comes from: the one rbitcoin gives. The flags read that name, so a name of
 * Bitcoin Core that slips through stores other flags for the same transaction.
 *
 * The table is the one of ordpool-parser, with the answers of both programs.
 * SYNTHETIC: the transactions around the scripts are made up.
 */
const HEIGHT = 900_000;
const HASH = 'cc'.repeat(32);
const TXID = 'aa'.repeat(32);
const SPENT = 'bb'.repeat(32);
const PLAIN = '0014' + '22'.repeat(20);
type Case = typeof ESPLORA_SCRIPT_TYPE_CASES[number];

const coreOutput = (script: string, type: string, value = 0.00001) => ({ value, n: 0, scriptPubKey: { asm: '', hex: script, type } });
/** What Core answers for a transaction with this output, or one that spends it. */
const coreTx = (vout: object, spends: object) => ({
  txid: TXID, hash: TXID, version: 2, locktime: 0, size: 100, vsize: 100, weight: 400, fee: 0.00001, hex: '',
  vin: [{ txid: SPENT, vout: 0, scriptSig: { asm: '', hex: '' }, sequence: 0xffffffff, prevout: { ...spends, generated: false, height: 1 } }],
  vout: [vout],
});
const creates = (c: Case) => coreTx(coreOutput(c.script, c.core), coreOutput(PLAIN, 'witness_v0_keyhash', 0.00002));
const consumes = (c: Case) => coreTx(coreOutput(PLAIN, 'witness_v0_keyhash'), coreOutput(c.script, c.core, 0.00002));

const esploraOutput = (scriptpubkey: string, scriptpubkey_type: string, value = 1000) =>
  ({ scriptpubkey, scriptpubkey_asm: scriptToAsm(scriptpubkey), scriptpubkey_type, value });
/** The same transaction as rbitcoin answers it. */
const rbitcoinTx = (vout: object, prevout: object | null) => ({
  txid: TXID, version: 2, locktime: 0, size: 100, weight: 400, fee: 1000,
  vin: [{ txid: SPENT, vout: 0, is_coinbase: false, scriptsig: '', scriptsig_asm: '', sequence: 0xffffffff, prevout }],
  vout: [vout],
  status: { confirmed: true, block_height: HEIGHT, block_hash: HASH, block_time: 1 },
});

const flags = async (tx: object): Promise<bigint> => BigInt(await Common.getTransactionFlags(tx as TransactionExtended, HEIGHT));
async function throughBlock(tx: object): Promise<IEsploraApi.Transaction> {
  jest.spyOn(bitcoinClient, 'getBlock').mockResolvedValue({ hash: HASH, height: HEIGHT, time: 1, confirmations: 1, tx: [tx] });
  return (await bitcoinCoreApi.$getTxsForBlock(HASH))[0];
}

describe('the type name of a script, from Bitcoin Core', () => {
  const getMempool = mempool.getMempool as jest.Mock;
  beforeEach(() => getMempool.mockReturnValue({}));
  afterEach(() => jest.restoreAllMocks());

  it.each(ESPLORA_SCRIPT_TYPE_CASES.map((c) => [c.name, c] as const))('%s: a created output is the one of rbitcoin, with its flags', async (_, c) => {
    const fromCore = await throughBlock(creates(c));
    const fromRbitcoin = rbitcoinTx(esploraOutput(c.script, c.rbitcoin), esploraOutput(PLAIN, 'v0_p2wpkh', 2000));
    expect(fromCore).toEqual(fromRbitcoin);
    expect(await flags(fromCore)).toBe(await flags(fromRbitcoin));
  });

  it.each(ESPLORA_SCRIPT_TYPE_CASES.map((c) => [c.name, c] as const))('%s: a spent output is the one of rbitcoin, with its flags', async (_, c) => {
    const fromCore = await throughBlock(consumes(c));
    expect(fromCore.vin[0].prevout).toEqual(esploraOutput(c.script, c.rbitcoin, 2000));
    const fromRbitcoin = rbitcoinTx(esploraOutput(PLAIN, 'v0_p2wpkh'), esploraOutput(c.script, c.rbitcoin, 2000));
    expect(await flags(fromCore)).toBe(await flags(fromRbitcoin));
  });

  /** The file is shared with `script-type-contract.spec.ts` of the website, which computes the same flags with its own code. */
  it('gives every script the flags that the website gives it', async () => {
    const computed = {};
    for (const c of ESPLORA_SCRIPT_TYPE_CASES) {
      computed[c.name] = { created: String(await flags(await throughBlock(creates(c)))), spent: String(await flags(await throughBlock(consumes(c)))) };
    }
    expect(computed).toEqual(require('./test-data/script-type-flags.json').flags);
  });

  it.each(ESPLORA_SCRIPT_TYPE_CASES.map((c) => [c.name, c] as const))('%s: an output fetched after its transaction is the one of rbitcoin', async (_, c) => {
    const { vin: [{ prevout: _prevout, ...input }], ...tx } = consumes(c);
    jest.spyOn(bitcoinClient, 'getRawTransaction').mockImplementation(async (txid) =>
      txid === SPENT ? { ...creates(c), vout: [coreOutput(c.script, c.core, 0.00002)] } : { ...tx, vin: [input] });
    const fetched = await bitcoinCoreApi.$getRawTransaction(TXID, false, true);
    expect(fetched.vin[0].prevout).toEqual(esploraOutput(c.script, c.rbitcoin, 2000));
  });

  it.each(ESPLORA_SCRIPT_TYPE_CASES.map((c) => [c.name, c] as const))('%s: an output fetched for a waiting transaction is the one of rbitcoin', async (_, c) => {
    getMempool.mockReturnValue({ [TXID]: rbitcoinTx(esploraOutput(PLAIN, 'v0_p2wpkh'), null) });
    jest.spyOn(bitcoinClient, 'getRawTransaction').mockResolvedValue({ ...creates(c), vout: [coreOutput(c.script, c.core, 0.00002)] });
    const waiting = await bitcoinCoreApi.$getRawTransaction(TXID, false, true);
    expect(waiting.vin[0].prevout).toEqual(esploraOutput(c.script, c.rbitcoin, 2000));
  });

  it('is the one of rbitcoin in the answer of POST /prevouts', async () => {
    const app = express().use(express.json());
    bitcoinRoutes.initRoutes(app);
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      jest.spyOn(bitcoinClient, 'getTxOut').mockImplementation(async (_txid, vout) => {
        const c = ESPLORA_SCRIPT_TYPE_CASES[vout as number];
        return coreOutput(c.script, c.core);
      });
      const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${config.MEMPOOL.API_URL_PREFIX}prevouts`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ESPLORA_SCRIPT_TYPE_CASES.map((_, vout) => ({ txid: SPENT, vout }))),
      });
      expect(await answer.json()).toEqual(ESPLORA_SCRIPT_TYPE_CASES.map((c) => ({ prevout: esploraOutput(c.script, c.rbitcoin), unconfirmed: false })));
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });

  it('comes with a coinbase whose input names no output, as rbitcoin says it', async () => {
    const coinbase = { ...creates(ESPLORA_SCRIPT_TYPE_CASES[0]), fee: undefined, vin: [{ coinbase: '03a0bb0d', sequence: 0xffffffff, txinwitness: ['00'.repeat(32)] }] };
    expect((await throughBlock(coinbase)).vin).toEqual([{
      txid: '00'.repeat(32), vout: 0xffffffff, is_coinbase: true, prevout: null, sequence: 0xffffffff,
      scriptsig: '03a0bb0d', scriptsig_asm: scriptToAsm('03a0bb0d'), witness: ['00'.repeat(32)],
    }]);
  });
});

/**
 * Bitcoin Core has other names for the same scripts. A new way to read its
 * transactions has to go through `convertCoreTransaction` or `convertCoreOutput`.
 */
describe('no transaction of Bitcoin Core reaches the backend without the conversion', () => {
  const SRC = path.join(__dirname, '..', '..');
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) { return e.name.startsWith('__') ? [] : files(file); }
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [file] : [];
  });
  /** Every match in the code of the backend, comments left out, counted per file. */
  function count(pattern: RegExp): Record<string, number> {
    return Object.fromEntries(files(SRC).flatMap((file) => {
      const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, '');
      const found = code.match(pattern)?.length;
      return found ? [[path.relative(SRC, file), found]] : [];
    }));
  }

  it('reads the type name of Core nowhere', () => {
    expect(count(/scriptPubKey\s*\??\.\s*type\b|scriptPubKey\s*\??\.?\[\s*['"]type|translateScriptPubKeyType/g)).toEqual({
      'api/liquid/elements-parser.ts': 1, // Elements, not Bitcoin: finds the burnt outputs of a Liquid block
    });
  });

  it('asks Core for transactions in these places only', () => {
    expect(count(/\.(getBlock\([^()]*,|getRawTransaction\(|decodeRawTransaction\(|getTxOut\()/g)).toEqual({
      // Through convertCoreTransaction and convertCoreOutput. `getBlock` with 0 or 1 holds no outputs, and two calls of `getTxOut` only ask whether an output is spent.
      'api/bitcoin/bitcoin-api.ts': 10,
      'api/bitcoin/bitcoin.routes.ts': 1,
      // Through convertVerboseBlockToSimplePlus of ordpool-parser.
      'api/ordpool-missing-stats.ts': 1,
      'tasks/_ordpool/detect-arc4-missed-stamps.ts': 1,
      'tasks/_ordpool/detect-pre-first-inscription-height.ts': 1,
      'tasks/_ordpool/recalculate-blocks.ts': 1,
      // Fees, weights and amounts, no scripts.
      'api/blocks.ts': 3,
      'repositories/BlocksRepository.ts': 1,
      'tasks/lightning/sync-tasks/funding-tx-fetcher.ts': 3,
      // Core's own answer, passed on under Core's own names.
      'api/bitcoin/bitcoin-core.routes.ts': 3,
      // Elements, not Bitcoin.
      'api/liquid/elements-parser.ts': 4,
    });
  });
});
