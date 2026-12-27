/**
 * Shared harness for the mint and inscribe funding-panel specs that run the
 * REAL ordpool-sdk (orchestrator, scanner, services, funding policy) behind
 * ordpool's DI wiring. About this app only: it builds the providers
 * `app.module.ts` builds and answers the network calls those SDK classes make.
 *
 * Faked, and only at the IO boundary:
 *   - `globalThis.fetch`: electrs `GET /api/address/:a/utxo` from the SDK's
 *     captured row (`electrsConfirmedUtxoFixture`, ordpool-sdk/testing), ord
 *     and cat21-ord `GET /output/:outpoint` from the SDK's canonical
 *     `/output` fixtures, or an HTTP 503 for a coin whose scan must fail;
 *     ord `GET /inscription/:id` for a batch parent (`ordInscriptionAnswer`),
 *     and the same `/output` answers on the ord base the rare-sat picker reads;
 *     electrs `GET /api/tx/:txid/outspend/:vout` with the SDK's captured
 *     answers (`OUTSPEND_ANSWERS`), unspent unless a spec says otherwise.
 *     Every other URL is answered 404, the indexer status reads on the mint
 *     hero fall back to their empty state on it.
 *   - WalletService's storage: a persisted `LAST_CONNECTED_WALLET`, which is
 *     how a reload restores a connection.
 *   - Leather's wallet API, for the specs that mint: `window.LeatherProvider`
 *     answers `signPsbt` in the shape the SDK's Leather signer reads
 *     (`{ result: { hex } }`), signing with the harness key; electrs
 *     `POST /api/tx` answers the txid as text, as esplora API.md documents.
 */
import { createHash } from 'crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import {
  Cat21ApiService, Cat21SdkConfig, Cat21Service, catIdOfCat21OrdKey, toScureNetwork, KnownOrdinalWalletType, LAST_CONNECTED_WALLET, Network, shortenIdentifier, TxnOutput, UtxoContentScanner, WalletInfo, WalletService,
  outpointKey, shortenOutpoint,
} from 'ordpool-sdk';
import { electrsConfirmedUtxoFixture, catInscriptionFixture, inscribedAt0CoinAnswers, inscribedOutputFixture, OUTSPEND_ANSWERS, OutputFixture } from 'ordpool-sdk/testing';

import { bitcoinNetwork, cat21Config, contentScanFor } from '@app/services/ordinals/sdk-tokens';
import { environment } from '../../../environments/environment';

/**
 * The network the harness runs on: regtest, the chain the SDK's captured
 * `/output` fixtures come from (their ord addresses are `bcrt1...`). The
 * content scan refuses an ord address from another network, so wallets,
 * services and scan all name this one.
 */
export const HARNESS_NETWORK = Network.Regtest;
const HARNESS_SCURE_NETWORK = toScureNetwork(HARNESS_NETWORK);

export const HARNESS_CONFIG: Cat21SdkConfig = {
  mempoolApiUrl: 'http://electrs.test',
  cat21ApiUrl: 'http://cat21-api.test',
  ordApiUrl: 'http://ord.test',
  cat21OrdApiUrl: 'http://cat21-ord.test',
  // The setting app.module.ts builds for the network the harness runs on.
  contentScan: contentScanFor(HARNESS_NETWORK),
};

/** A deterministic private key from one repeated byte. Only for building real addresses and signatures. */
function privkeyFrom(byte: number): Uint8Array {
  return new Uint8Array(32).fill(byte);
}

/** The public key of `privkeyFrom(byte)`. */
function pubkeyFrom(byte: number): Uint8Array {
  return secp256k1.getPublicKey(privkeyFrom(byte), true);
}

/** A digest of the running test's name, so the coins and the address it uses belong to no other test of the file. */
const testDigest = (): string => createHash('sha256').update(expect.getState().currentTestName ?? '').digest('hex');

/**
 * The payment key of the running test's wallets, the key that signs a funding
 * input. Every test pays from an address of its own: the SDK counts the change
 * of a transaction sent from this page as being on its way to that address,
 * for as long as the module is loaded.
 */
const paymentKey = (): Uint8Array => hex.decode(testDigest());

/**
 * A wallet whose payment and ordinals addresses are DIFFERENT (Xverse's
 * layout): `recommendFunding` sees topology `separate-payment-address`.
 */
export function separateAddressWallet(): WalletInfo {
  const pay = secp256k1.getPublicKey(paymentKey(), true);
  const ord = pubkeyFrom(0x22);
  return {
    type: KnownOrdinalWalletType.xverse,
    paymentAddress: btc.p2wpkh(pay, HARNESS_SCURE_NETWORK).address!, // why: p2wpkh of a valid compressed key always has an address
    paymentPublicKey: hex.encode(pay),
    ordinalsAddress: btc.p2tr(ord.slice(1), undefined, HARNESS_SCURE_NETWORK).address!, // why: p2tr of a valid x-only key always has an address
    ordinalsPublicKey: hex.encode(ord),
    signingSupported: true,
  };
}

/**
 * `separateAddressWallet`'s addresses and keys as a Leather wallet, whose
 * signer `installLeatherSigner` answers, so a spec can mint end to end.
 */
export function separateAddressLeatherWallet(): WalletInfo {
  return { ...separateAddressWallet(), type: KnownOrdinalWalletType.leather };
}

/** One `signPsbt` request Leather received: the PSBT as sent and the input it was asked to sign. */
export interface LeatherSignRequest {
  psbt: btc.Transaction;
  signAtIndex: number;
}

/**
 * Answer Leather's `window.LeatherProvider.request('signPsbt', ...)` the way
 * the wallet does after the user approves: the PSBT comes back with the
 * requested input signed by the payment key. Returns every request received,
 * and a function that removes the provider again.
 */
export function installLeatherSigner(): { requests: LeatherSignRequest[]; uninstall: () => void } {
  const requests: LeatherSignRequest[] = [];
  const win = window as unknown as { LeatherProvider?: unknown };
  win.LeatherProvider = {
    request: async (method: string, params: { hex: string; signAtIndex: number }) => {
      if (method !== 'signPsbt') { throw new Error(`the harness Leather answers signPsbt only, got ${method}`); }
      requests.push({ psbt: btc.Transaction.fromPSBT(hex.decode(params.hex)), signAtIndex: params.signAtIndex });
      const tx = btc.Transaction.fromPSBT(hex.decode(params.hex));
      tx.signIdx(paymentKey(), params.signAtIndex);
      return { result: { hex: hex.encode(tx.toPSBT()) } };
    },
  };
  return { requests, uninstall: () => { delete win.LeatherProvider; } };
}

/** `separateAddressWallet`'s addresses and keys as a CAT-21 wallet, whose provider `installRefusingCat21Wallet` stands in for. */
export function separateAddressCat21Wallet(): WalletInfo {
  return { ...separateAddressWallet(), type: KnownOrdinalWalletType.cat21wallet };
}

/** What the CAT-21 wallet says beside its code. It is for developers and never shown. */
export const CAT21_WALLET_WORDS = 'words for developers';

/**
 * A CAT-21 wallet that answers every request with the JSON-RPC error `code`.
 * 16 is its answer to a site that is not connected (`UNAUTHENTICATED`,
 * cat21-wallet `packages/rpc/src/rpc/schemas.ts`). Returns the methods asked,
 * and a function that removes the provider again.
 */
export function installRefusingCat21Wallet(code: number): { asked: string[]; uninstall: () => void } {
  const asked: string[] = [];
  const win = window as unknown as { Cat21Provider?: unknown };
  win.Cat21Provider = {
    isCat21: true,
    request: async (method: string) => {
      asked.push(method);
      throw { jsonrpc: '2.0', id: '1', error: { code, message: CAT21_WALLET_WORDS } };
    },
  };
  return { asked, uninstall: () => { delete win.Cat21Provider; } };
}

/** The outpoint a PSBT input spends, as `txid:vout`. */
export function inputOutpoint(psbt: btc.Transaction, index: number): string {
  const input = psbt.getInput(index);
  if (!input.txid || input.index === undefined) { throw new Error(`PSBT input ${index} names no outpoint`); }
  return `${hex.encode(input.txid)}:${input.index}`;
}

/**
 * A wallet that uses ONE taproot address for both (UniSat's layout):
 * `recommendFunding` sees topology `one-address`.
 */
export function oneAddressWallet(): WalletInfo {
  const key = pubkeyFrom(0x33);
  const address = btc.p2tr(key.slice(1), undefined, HARNESS_SCURE_NETWORK).address!; // why: p2tr of a valid x-only key always has an address
  return {
    type: KnownOrdinalWalletType.unisat,
    paymentAddress: address,
    paymentPublicKey: hex.encode(key),
    ordinalsAddress: address,
    ordinalsPublicKey: hex.encode(key),
    signingSupported: true,
  };
}

/**
 * One confirmed electrs UTXO row: the SDK's captured `GET /address/:a/utxo`
 * row with its outpoint and value set per coin. Every test has coins of its
 * own: the SDK keeps a coin the page has spent out of every later coin list,
 * for as long as the module is loaded. Within one test the same `byte` is the
 * same coin.
 */
export function electrsUtxo(byte: string, value: number): TxnOutput {
  return electrsConfirmedUtxoFixture({ txid: byte.repeat(56) + testDigest().slice(0, 8), vout: 0, value });
}

export const outpointOf = (u: { txid: string; vout: number }): string => `${u.txid}:${u.vout}`;

/**
 * Stock ord's `GET /inscription/<id>` answer for an inscription sitting on
 * `coin` at `address`, with `id`, `satpoint`, `address` and `value` set to
 * this inscription. Every other field is the SDK's verbatim stock-ord capture
 * of an inscription at offset 0 (`inscribedAt0CoinAnswers`, SDK regtest run
 * 50396667599).
 */
export function ordInscriptionAnswer(id: string, coin: TxnOutput, address: string, offset = 0): unknown {
  const [captured] = Object.values(inscribedAt0CoinAnswers().ordInscriptions);
  return {
    ...captured,
    id,
    satpoint: `${coin.txid}:${coin.vout}:${offset}`,
    address,
    value: coin.value,
  };
}

/** An outpoint as the funding panel shows it: the txid shortened, the vout whole. */
export const shortOutpointOf = (u: { txid: string; vout: number }): string => shortenOutpoint(outpointKey(u));

/** The full outpoint an element names in its title, after checking it shows the short form. */
export function namedOutpoint(el: Element | null): string {
  const title = el?.getAttribute('title') ?? '';
  const [txid, vout] = title.split(':');
  expect(textOf(el)).toBe(shortOutpointOf({ txid, vout: Number(vout) }));
  return title;
}

/**
 * The full outpoint a coin card's meta line names (its `title`), after
 * checking the line ends with that outpoint shortened the SDK's way
 * (`shortenIdentifier`): "Fee 306 sat · bbbbbbbb…bbbbbbbb:0".
 */
export function cardOutpoint(el: Element | null): string {
  const title = el?.getAttribute('title') ?? '';
  const [txid, vout] = title.split(':');
  expect(textOf(el).endsWith(`${shortenIdentifier(txid)}:${vout}`)).toBe(true);
  return title;
}

/**
 * What the fake network answers for one coin: both `/output` reads, and where
 * stock ord's `/inscription` places each inscription the scan names
 * (`inscriptionOffset`, the sat offset into the coin, one for all of them or
 * one per inscription id; 0 when absent), and
 * whether electrs says a mempool transaction spends the coin while it still
 * lists it in the UTXO read (`spentInMempool`; unspent when absent).
 */
export type CoinScan = (OutputFixture & { inscriptionOffset?: number | ReadonlyMap<string, number>; spentInMempool?: boolean }) | 'ord-unavailable';

/**
 * A coin carrying `id` 1000 sats in, off its first sat: the new inscription
 * or cat goes onto sat 0, so this inscription leaves with the coin and the
 * funding notice names it. At offset 0 it would stay under the new output and
 * be told as an info line instead.
 */
export function leavingInscriptionFixture(id: string): OutputFixture & { inscriptionOffset: number } {
  return { ...inscribedOutputFixture(id), inscriptionOffset: 1000 };
}

/**
 * The fake network. `scans` is mutable so a spec can change what ord answers
 * between two reads (the retry path).
 */
export class FakeNetwork {
  readonly utxosByAddress = new Map<string, TxnOutput[]>();
  readonly scans = new Map<string, CoinScan>();
  /**
   * Cat number per cat21-ord key (`<mint txid>i0`, the form cat21-ord lists in
   * `/output.cats` and is asked by), answered on cat21-ord's
   * `GET /inscription/<key>` with the SDK's `catInscriptionFixture(catId,
   * number)`: the captured cat21-ord record with this cat's key and number. A
   * key not listed answers 404, which the scanner reads as an unknown number.
   */
  readonly catNumbers = new Map<string, number>();
  /**
   * ord's `GET /inscription/<id>` answer per inscription id, on the ord base
   * the inscribe page resolves a batch's parent ids with
   * (`environment.ordBaseUrls[0]`). Build it with `ordInscriptionAnswer`. An
   * id not listed answers 404.
   */
  readonly ordInscriptions = new Map<string, unknown>();
  readonly requested: string[] = [];
  /** Raw transactions posted to electrs `POST /api/tx`, in order. */
  readonly broadcasts: string[] = [];
  /**
   * When set, electrs refuses `POST /api/tx` with this body and status 400,
   * the shape electrs gives a node's reject reason (captured on ordpool.space:
   * `sendrawtransaction RPC error: {"code":-26,"message":"..."}`).
   */
  broadcastReject: string | null = null;
  /** The status of that refusal. A 5xx leaves open whether the node took the transaction. */
  broadcastRejectStatus = 400;
  /**
   * Whether electrs takes a commit and reveal: `POST /api/txs/test` allows both
   * and `POST /api/txs/package` reports success, in the shape the SDK's
   * `recordingInscribeTransport` documents. Both answer 404 while this is off.
   */
  takesPackages = false;
  /** Core's reason with which the dry run (`POST /api/txs/test`) refuses the commit. */
  commitRefusal: string | null = null;
  /** The pairs posted to `POST /api/txs/package`, in order. */
  readonly packages: string[][] = [];
  /** When set, electrs answers the UTXO read of every address with this status (a failed coin read). */
  utxoReadStatus: number | null = null;

  /**
   * ord's answer for an inscription that a scanned output lists: its satpoint
   * on that output, at offset 0 where the SDK's captured output fixtures carry
   * it, its address and value the output's. Built by `ordInscriptionAnswer`
   * from the SDK's stock-ord capture. Undefined when no scanned output lists `id`.
   */
  private inscriptionOnScannedOutput(id: string): unknown {
    for (const [outpoint, scan] of this.scans) {
      if (scan === 'ord-unavailable' || !(scan.ord.inscriptions ?? []).includes(id)) { continue; }
      const [txid, vout] = outpoint.split(':');
      const value = (scan.ord as { value?: number }).value ?? 0;
      return ordInscriptionAnswer(id, { txid, vout: Number(vout), value } as TxnOutput, (scan.ord as { address?: string }).address ?? '', (typeof scan.inscriptionOffset === 'object' ? scan.inscriptionOffset.get(id) : scan.inscriptionOffset) ?? 0);
    }
    return undefined;
  }

  install(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      this.answer(String(input), init)) as typeof fetch;
  }

  private answer(url: string, init?: RequestInit): Response {
    this.requested.push(url);
    // The two members the SDK's fetch helpers read (`ok`, `status`) plus the
    // body readers; jsdom ships no `Response` to construct.
    const json = (body: unknown): Response => ({
      ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body),
    }) as unknown as Response;
    const fail = (status: number, body: string): Response => ({
      ok: false, status, json: async () => { throw new Error(body); }, text: async () => body,
    }) as unknown as Response;

    if (url === 'http://electrs.test/api/tx' && init?.method === 'POST' && typeof init.body === 'string') {
      this.broadcasts.push(init.body);
      if (this.broadcastReject !== null) { return fail(this.broadcastRejectStatus, this.broadcastReject); }
      const txid = btc.Transaction.fromRaw(hex.decode(init.body)).id;
      return { ok: true, status: 200, text: async () => txid } as unknown as Response;
    }
    const packageMatch = url.match(/^http:\/\/electrs\.test\/api\/txs\/(test|package)$/);
    if (packageMatch && this.takesPackages && init?.method === 'POST' && typeof init.body === 'string') {
      const pair = JSON.parse(init.body) as string[];
      const ids = pair.map((raw) => btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }).id);
      if (packageMatch[1] === 'test' && this.commitRefusal !== null) {
        return json(ids.map((txid, i) => (i === 0 ? { txid, wtxid: txid, allowed: false, 'reject-reason': this.commitRefusal } : { txid, wtxid: txid })));
      }
      if (packageMatch[1] === 'test') { return json(ids.map((txid) => ({ txid, wtxid: txid, allowed: true, 'reject-reason': null }))); }
      this.packages.push(pair);
      return json({ package_msg: 'success', 'tx-results': Object.fromEntries(ids.map((txid) => [txid, { txid, error: null }])) });
    }
    const utxoMatch = url.match(/^http:\/\/electrs\.test\/api\/address\/([^/]+)\/utxo$/);
    if (utxoMatch) {
      if (this.utxoReadStatus !== null) { return fail(this.utxoReadStatus, 'electrs unavailable'); }
      return json(this.utxosByAddress.get(utxoMatch[1]) ?? []);
    }
    const outspendMatch = url.match(/^http:\/\/electrs\.test\/api\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/);
    if (outspendMatch) {
      const scan = this.scans.get(`${outspendMatch[1]}:${outspendMatch[2]}`);
      return json(scan && scan !== 'ord-unavailable' && scan.spentInMempool ? OUTSPEND_ANSWERS.mempool : OUTSPEND_ANSWERS.unspent);
    }
    const catMatch = url.match(/^http:\/\/cat21-ord\.test\/inscription\/(.+)$/);
    if (catMatch) {
      const number = this.catNumbers.get(catMatch[1]);
      if (number === undefined) { return fail(404, `no cat number for ${catMatch[1]}`); }
      return json(catInscriptionFixture(catIdOfCat21OrdKey(catMatch[1]), number));
    }
    // ord's /inscription/<id>: on the ord base the page resolves parents with,
    // and on the scanner's ord, where the SDK reads an inscription's satpoint
    // on a coin an inscription spends for its own sake (inspectCatUtxo).
    const inscriptionMatch = url.match(/^(?:https:\/\/ord\.ordpool\.space|http:\/\/ord\.test)\/inscription\/(.+)$/);
    if (inscriptionMatch && (url.startsWith(`${environment.ordBaseUrls[0]}/`) || url.startsWith(`${HARNESS_CONFIG.ordApiUrl}/`))) {
      const id = inscriptionMatch[1];
      const body = this.ordInscriptions.get(id) ?? this.inscriptionOnScannedOutput(id);
      return body === undefined ? fail(404, `no inscription ${id}`) : json(body);
    }
    // The rare-sat picker reads sat ranges from the ord base the page resolves
    // parents with; the same coin answers there as on the scanner's ord.
    if (url.startsWith(`${environment.ordBaseUrls[0]}/output/`)) {
      const scan = this.scans.get(url.slice(`${environment.ordBaseUrls[0]}/output/`.length));
      if (!scan) { return fail(404, `no fixture for ${url}`); }
      if (scan === 'ord-unavailable') { return fail(503, 'ord unavailable'); }
      return json(scan.ord);
    }
    const outputMatch = url.match(/^http:\/\/(ord|cat21-ord)\.test\/output\/(.+)$/);
    if (outputMatch) {
      const scan = this.scans.get(outputMatch[2]);
      if (!scan) { return fail(404, `no fixture for ${outputMatch[2]}`); }
      if (scan === 'ord-unavailable') { return fail(503, 'ord unavailable'); }
      return json(outputMatch[1] === 'ord' ? scan.ord : scan.cat21Ord);
    }
    return fail(404, `not served by the harness: ${url}`);
  }
}

/**
 * The SDK providers `app.module.ts` registers, constructed for real. `config`
 * defaults to the harness's own; a spec passes another content-scan setting
 * (rare palindromes on) through it.
 */
export function sdkProviders(wallet: WalletInfo, config: Cat21SdkConfig = HARNESS_CONFIG) {
  const stored = new Map<string, string>([[LAST_CONNECTED_WALLET, JSON.stringify(wallet)]]);
  const storage = {
    getValue: (k: string) => stored.get(k) ?? null,
    setValue: (k: string, v: string) => { stored.set(k, v); },
    removeItem: (k: string) => { stored.delete(k); },
  };
  return [
    { provide: bitcoinNetwork, useValue: HARNESS_NETWORK },
    { provide: cat21Config, useValue: config },
    { provide: Cat21ApiService, useFactory: () => new Cat21ApiService(config) },
    { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(config) },
    { provide: WalletService, useFactory: () => new WalletService({ storage, network: HARNESS_NETWORK }) },
    { provide: Cat21Service, useFactory: () => new Cat21Service(config, HARNESS_NETWORK) },
  ];
}

/**
 * Let the SDK's promise chains run until `done()` holds, rendering between
 * turns. Bounded: the fake network answers synchronously, so a state that
 * needs more turns than this is a defect in the wiring, not a slow network.
 */
export async function settle(render: () => void, done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200; turn++) {
    render();
    if (done()) { return; }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  render();
  if (!done()) { throw new Error('settle: the funding panel never reached the awaited state'); }
}

/** Visible text of an element, whitespace collapsed the way a reader sees it. */
export function textOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}
