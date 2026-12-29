import { expect, Page } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { secp256k1 } from '@noble/curves/secp256k1';
import { catIdOfCat21OrdKey } from 'ordpool-sdk';
import { OUTSPEND_ANSWERS, electrsConfirmedUtxoFixture, catInscriptionFixture, catOutputFixture, cleanOutputFixture, inscribedAt0CoinAnswers, inscribedOutputFixture, notIndexedOutputFixture, rareSatOutputFixture, runeOutputFixture } from 'ordpool-sdk/testing';
import type { Recommendedfees } from '../../src/app/interfaces/websocket.interface';

/**
 * The page's outside world for the form checks, answered in the browser: the
 * mempool websocket (fee rates, fiat rate), the coin list of the connected
 * wallet (electrs `/address/<a>/utxo`) and the asset scan of each coin (ord
 * and cat21-ord `/output/<outpoint>`). The coin and scan answers are the SDK's
 * captured fixtures (`electrs-utxo.fixtures`, `utxo-content.fixtures`); the
 * websocket frame carries the `fees` and `conversions` fields the page's
 * WebsocketService reads, typed by the app's own `Recommendedfees`. No request
 * leaves the machine: the dev server has no proxy and the browser is offline.
 *
 * A wallet is "connected" the way a returning visitor's is, by the
 * `LAST_CONNECTED_WALLET` entry the WalletService restores on load, and a
 * Leather provider object is present so the connect dialog detects Leather.
 * Nothing here signs: the checks never click the primary button.
 */

const INSCRIPTION_ID = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';

const key = (b: number): Uint8Array => secp256k1.getPublicKey(new Uint8Array(32).fill(b), true);
const payPub = key(0x11);
const ordPub = key(0x22);

export const LEATHER = {
  type: 'leather',
  paymentAddress: btc.p2wpkh(payPub).address,
  paymentPublicKey: hex.encode(payPub),
  ordinalsAddress: btc.p2tr(ordPub.slice(1)).address,
  ordinalsPublicKey: hex.encode(ordPub),
  signingSupported: true,
};

/** A wallet that keeps bitcoin and assets at one address, as UniSat does. */
export const ONE_ADDRESS = {
  type: 'unisat',
  paymentAddress: LEATHER.ordinalsAddress,
  paymentPublicKey: LEATHER.ordinalsPublicKey,
  ordinalsAddress: LEATHER.ordinalsAddress,
  ordinalsPublicKey: LEATHER.ordinalsPublicKey,
  signingSupported: true,
};

/** An address of someone else, for a file in a batch that goes to another recipient. */
export const SOMEONE_ELSE = btc.p2tr(key(0x33).slice(1)).address as string;

// Rates with two decimals and two-digit integers: the widest text the fee bar
// shows, so the width checks meet the worst case.
const FEES: Recommendedfees = { fastestFee: 12.34, halfHourFee: 10.12, hourFee: 8.76, economyFee: 0.12, minimumFee: 0.1 };
const CONVERSIONS = { time: Math.floor(Date.now() / 1000), USD: 90_000, EUR: 78_000 };
/** A high rate: with a large change the fiat column takes its widest realistic width. */
const CONVERSIONS_HIGH = { time: Math.floor(Date.now() / 1000), USD: 250_000, EUR: 220_000 };

const CLEAN = electrsConfirmedUtxoFixture({ txid: 'c1ea'.repeat(16), vout: 0, value: 40_000 });
/**
 * A coin carrying the inscription `INSCRIPTION_ID` in the middle of its
 * 50 000 sats: far past the mint's cat output and an inscribe's commit
 * output, and far before the fee the forms take from the coin's end, so on
 * every form the change returns it home and the notice names it. ordpool-sdk
 * 282ddbe9 follows every asset through the built transaction; one that the
 * commit output or the fee takes asks for a box instead (form lane
 * 50494638482 at offset 19 000 of 20 000). 50 000 sats is the auto-scan
 * ceiling (AUTO_SCAN_MAX_VALUE_SAT), so the coin is still read.
 */
const INSCRIBED = electrsConfirmedUtxoFixture({ txid: 'a55e'.repeat(16), vout: 0, value: 50_000 });
const INSCRIBED_OFFSET = 25_000;
/** A coin of 1 BTC: a large change, the widest sat and fiat amounts the ledger shows, and enough for a large inscription at a high rate. */
const LARGE = electrsConfirmedUtxoFixture({ txid: 'c0c0'.repeat(16), vout: 0, value: 100_000_000 });
const RUNED = electrsConfirmedUtxoFixture({ txid: 'b0b0'.repeat(16), vout: 0, value: 20_000 });
/** A coin at the ordinals address whose first sat is rare and already carries the inscription `INSCRIPTION_ID`. */
const RARE_INSCRIBED = electrsConfirmedUtxoFixture({ txid: 'a1a1'.repeat(16), vout: 0, value: 20_000 });
/** A coin ord has not indexed yet: its contents, and the sat a new output lands on, are unchecked. */
const UNINDEXED = electrsConfirmedUtxoFixture({ txid: 'd00d'.repeat(16), vout: 0, value: 20_000 });
/** A coin carrying a cat. */
const CAT = electrsConfirmedUtxoFixture({ txid: 'ca7c'.repeat(16), vout: 0, value: 20_000 });
/**
 * A coin with more inscriptions than are named one by one: `MANY_STAYING` on its
 * first sat, which the new output lands on and which stays the wallet's, and
 * `MANY_TO_FEE` on its last sat, which the fee takes.
 */
const MANY = electrsConfirmedUtxoFixture({ txid: 'e1e1'.repeat(16), vout: 0, value: 50_000 });
export const MANY_STAYING = Array.from({ length: 12 }, (_, i) => `${'5a'.repeat(32)}i${i}`);
export const MANY_TO_FEE = Array.from({ length: 11 }, (_, i) => `${'fe'.repeat(32)}i${i}`);
/**
 * A coin with more rare sats than the SDK lists: the first sats of 1 200
 * blocks of the first halving epoch (50 BTC each), then plain sats that hold
 * no palindrome (the only 13-digit one starting 5000100 is 5000100010005).
 */
const MANY_RARE = electrsConfirmedUtxoFixture({ txid: 'e2e2'.repeat(16), vout: 0, value: 50_000 });
const MANY_RARE_RANGES: Array<[number, number]> = [
  ...Array.from({ length: 1_200 }, (_, i): [number, number] => [(2_100 + i) * 5_000_000_000, (2_100 + i) * 5_000_000_000 + 1]),
  [5_000_100_020_000, 5_000_100_020_000 + 48_800],
];
/** A plain coin of 1 000 bitcoin: the longest amount line a card has to hold, with its value at the high rate. */
const HUGE = electrsConfirmedUtxoFixture({ txid: 'c1c1'.repeat(16), vout: 0, value: 100_000_000_000 });
/** A plain coin too small to pay for anything at the fee the page starts with. */
const SMALL = electrsConfirmedUtxoFixture({ txid: 'e3e3'.repeat(16), vout: 0, value: 1_000 });
/**
 * Twelve plain coins, more than the SDK asks an index about before it gives up
 * on a silent one. Above the auto-scan ceiling (AUTO_SCAN_MAX_VALUE_SAT), so the
 * coins left out stay unchecked until someone checks them.
 */
export const TWELVE = Array.from({ length: 12 }, (_, i) => electrsConfirmedUtxoFixture({ txid: (0x10 + i).toString(16).repeat(32), vout: 0, value: 60_000 + i }));
/** Thirty plain coins that pay for a mint or a small file and are below the auto-scan ceiling, so the page checks each of them by itself. */
export const THIRTY_SMALL = Array.from({ length: 30 }, (_, i) => electrsConfirmedUtxoFixture({ txid: (0x40 + i).toString(16).repeat(32), vout: 0, value: 9_000 + i }));
/**
 * The longest rune name ord can write: the 28 letters of its highest rune (`crates/ordinals/src/rune.rs`), a spacer
 * between every two. The spacers (U+2022) offer no break point, so a narrow card must wrap it.
 */
export const LONG_RUNE_NAME = [...'BCGDENLQRQWDSLRUGSNLBTMFIJAV'].join('\u2022');

export interface Visit {
  /** A connected Leather wallet, the wallet with one address for everything, or none. */
  wallet: boolean | 'one-address';
  /** `clean`: one plain coin; `both`: an inscribed coin and a plain one; `rune`: a coin with a long-named rune and a plain one; `rune-only`: that rune coin alone; `inscribed-only`: the inscribed coin alone; `large`: one plain coin of 100 000 000 sat; `rare-inscribed`: a plain coin at the payment address and, at the ordinals address, a coin whose rare first sat already carries an inscription; `unindexed`: a coin ord has not indexed and a plain one; `cat`: a coin carrying a cat and a plain one; `cat-only`: that cat coin alone; `inscribed-fee`: the inscribed coin alone, its inscription on its last sat, which the fee takes; `many`: the coin with many inscriptions and a plain one; `many-only`: that coin alone; `many-rare`: the coin with more rare sats than the SDK lists, alone; `small`: one plain coin that pays for nothing; `huge`: one plain coin of 1 000 bitcoin; `twelve`: twelve plain coins; `thirty-small`: thirty plain coins the page checks by itself. */
  coins?: 'clean' | 'both' | 'rune' | 'rune-only' | 'inscribed-only' | 'large' | 'rare-inscribed' | 'unindexed' | 'cat' | 'cat-only' | 'inscribed-fee' | 'many' | 'many-only' | 'many-rare' | 'small' | 'huge' | 'twelve' | 'thirty-small';
  /** A live fiat rate in the websocket frame (default), a high one, or none: the forms then show sats alone. */
  rate?: boolean | 'high';
  /** While it holds, both ords take a coin's `/output` read and never answer it. */
  isIndexSilent?: () => boolean;
  /** The one index that answers a coin's `/output` read with 503, while the other one answers: the coin is read in part. */
  failingIndex?: 'ord' | 'cat21-ord';
  /** While it holds, the inscribed coin carries `SECOND_INSCRIPTION` too, on the same sat as the first. */
  hasSecondInscription?: () => boolean;
}

/** An inscription that joins the inscribed coin while the page is open (`hasSecondInscription`). */
export const SECOND_INSCRIPTION = `${'5e'.repeat(32)}i0`;

/**
 * The SDK's clean coin on sats a mainnet scan also calls plain. The captured
 * answer spans 100 000 sats from 664 999 899 946, which on mainnet (the rare
 * palindrome check always on) holds the 3D palindrome 664 999 999 466; its
 * first 10 000 sats hold none (the SDK's findPalindromeSats over that range
 * answers []).
 */
function plainOutputFixture(): ReturnType<typeof cleanOutputFixture> {
  const fx = cleanOutputFixture();
  const start = fx.ord.sat_ranges[0][0];
  const ranges: Array<[number, number]> = [[start, start + 10_000]];
  return { ord: { ...fx.ord, sat_ranges: ranges }, cat21Ord: { ...fx.cat21Ord, sat_ranges: ranges } } as ReturnType<typeof cleanOutputFixture>;
}

/**
 * A captured `/output` answer at the connected wallet's address. The SDK's
 * fixtures come from regtest (`bcrt1...` addresses) and the page under test is
 * the mainnet app: its content scan refuses an ord address from another
 * network, and an answer without an address is never clean (ordpool-sdk
 * 477d662). The routed coins are the wallet's own, so ord names its address,
 * as it does on chain. Everything else the scan reads stays as captured.
 */
function atWalletAddress<T extends { address?: string }>(answer: T, address: string = LEATHER.paymentAddress): T {
  return { ...answer, address };
}

/** The rare-sat coin's scan: the SDK's captured rare-sat answer with the inscription on its first sat. */
function rareInscribedOutputFixture(): ReturnType<typeof rareSatOutputFixture> {
  const fx = rareSatOutputFixture();
  return { ord: { ...fx.ord, inscriptions: [INSCRIPTION_ID] }, cat21Ord: fx.cat21Ord } as ReturnType<typeof rareSatOutputFixture>;
}

/** The SDK's captured inscribed answer, listing every inscription of the `MANY` coin. */
function manyInscriptionsOutputFixture(): ReturnType<typeof inscribedOutputFixture> {
  const fx = inscribedOutputFixture(INSCRIPTION_ID);
  return { ord: { ...fx.ord, inscriptions: [...MANY_STAYING, ...MANY_TO_FEE] }, cat21Ord: fx.cat21Ord } as ReturnType<typeof inscribedOutputFixture>;
}

/** The SDK's captured rare-sat answer over the ranges of the `MANY_RARE` coin. */
function manyRareSatsOutputFixture(): ReturnType<typeof rareSatOutputFixture> {
  const fx = rareSatOutputFixture();
  return { ord: { ...fx.ord, sat_ranges: MANY_RARE_RANGES }, cat21Ord: { ...fx.cat21Ord, sat_ranges: MANY_RARE_RANGES } } as ReturnType<typeof rareSatOutputFixture>;
}

export async function visit(page: Page, path: string, { wallet, coins = 'clean', rate = true, isIndexSilent = () => false, failingIndex, hasSecondInscription = () => false }: Visit): Promise<void> {
  const connected = wallet === 'one-address' ? ONE_ADDRESS : LEATHER;
  if (wallet) {
    await page.addInitScript((w) => { localStorage.setItem('LAST_CONNECTED_WALLET', w); }, JSON.stringify(connected));
  }
  await page.addInitScript(() => {
    // A wallet the spec put there itself stays.
    (window as unknown as { LeatherProvider?: object }).LeatherProvider ??= { request: async () => { throw new Error('the form checks never sign'); } };
  });
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    ws.onMessage(() => undefined);
    // `loadingIndicators: {}` is the backend's idle state (loading-indicators.ts
    // deletes a key at 100 %); without it the fee bar stays a loading skeleton.
    const frame = { fees: FEES, loadingIndicators: {} };
    ws.send(JSON.stringify(rate ? { ...frame, conversions: rate === 'high' ? CONVERSIONS_HIGH : CONVERSIONS } : frame));
  });
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/address\/[^/]+\/utxo$/, (r) => r.fulfill(json(coins === 'rare-inscribed' ? (r.request().url().includes(connected.ordinalsAddress) ? [RARE_INSCRIBED] : [CLEAN]) : coins === 'both' ? [INSCRIBED, CLEAN] : coins === 'rune' ? [RUNED, CLEAN] : coins === 'rune-only' ? [RUNED] : coins === 'inscribed-only' || coins === 'inscribed-fee' ? [INSCRIBED] : coins === 'large' ? [LARGE] : coins === 'unindexed' ? [UNINDEXED, CLEAN] : coins === 'cat' ? [CAT, CLEAN] : coins === 'cat-only' ? [CAT] : coins === 'many' ? [MANY, CLEAN] : coins === 'many-only' ? [MANY] : coins === 'many-rare' ? [MANY_RARE] : coins === 'small' ? [SMALL] : coins === 'huge' ? [HUGE] : coins === 'twelve' ? TWELVE : coins === 'thirty-small' ? THIRTY_SMALL : [CLEAN])));
  // electrs' answer for a coin nothing has spent, which the scanner reads beside
  // both ords' /output for a coin that carries something (captured, ordpool-sdk/testing).
  await page.route(/\/api\/tx\/[0-9a-f]{64}\/outspend\/\d+$/, (r) => r.fulfill(json(OUTSPEND_ANSWERS.unspent)));
  await page.route(/^https:\/\/ord\.(ordpool|cat21)\.space\/output\//, (r) => {
    if (isIndexSilent()) { return; }
    const url = r.request().url();
    if (failingIndex === (url.includes('ord.cat21.space') ? 'cat21-ord' : 'ord')) { return r.fulfill({ status: 503, body: 'busy' }); }
    const outpoint = url.split('/output/')[1];
    const fx = outpoint.startsWith('a55e') ? inscribedOutputFixture(INSCRIPTION_ID) : outpoint.startsWith('b0b0') ? runeOutputFixture(LONG_RUNE_NAME) : outpoint.startsWith('a1a1') ? rareInscribedOutputFixture()
      : outpoint.startsWith('d00d') ? notIndexedOutputFixture() : outpoint.startsWith('ca7c') ? catOutputFixture()
      : outpoint.startsWith('e1e1') ? manyInscriptionsOutputFixture() : outpoint.startsWith('e2e2') ? manyRareSatsOutputFixture() : plainOutputFixture();
    if (outpoint.startsWith('a55e') && hasSecondInscription()) { fx.ord.inscriptions = [INSCRIPTION_ID, SECOND_INSCRIPTION]; }
    const owner = outpoint.startsWith('a1a1') ? connected.ordinalsAddress : connected.paymentAddress;
    return r.fulfill(json(atWalletAddress(url.includes('ord.cat21.space') ? fx.cat21Ord : fx.ord, owner)));
  });
  // Stock ord's /inscription/<id> for the inscription on the coin this visit
  // serves: the SDK's verbatim stock-ord capture (inscribedAt0CoinAnswers),
  // placed on the rare-sat coin's first sat at the ordinals address, or
  // INSCRIBED_OFFSET sats into the inscribed coin at the payment address.
  // With `inscribed-fee` on the coin's last sat: the fee is taken from the
  // coin's end, so that sat goes to the miner on every form.
  const inscribedCoin = coins === 'rare-inscribed'
    ? { coin: RARE_INSCRIBED, address: connected.ordinalsAddress, offset: 0 }
    : { coin: INSCRIBED, address: connected.paymentAddress, offset: coins === 'inscribed-fee' ? INSCRIBED.value - 1 : INSCRIBED_OFFSET };
  await page.route(/^https:\/\/ord\.ordpool\.space\/inscription\//, (r) => {
    const id = decodeURIComponent(r.request().url().split('/inscription/')[1]);
    const placed = MANY_STAYING.includes(id) ? { id, coin: MANY, address: connected.paymentAddress, offset: 0 }
      : MANY_TO_FEE.includes(id) ? { id, coin: MANY, address: connected.paymentAddress, offset: MANY.value - 1 }
        : { id: id === SECOND_INSCRIPTION ? id : INSCRIPTION_ID, ...inscribedCoin };
    return r.fulfill(json({
      ...Object.values(inscribedAt0CoinAnswers().ordInscriptions)[0],
      id: placed.id,
      satpoint: `${placed.coin.txid}:${placed.coin.vout}:${placed.offset}`,
      address: placed.address,
      value: placed.coin.value,
    }));
  });
  // cat21-ord's /inscription/<key> for the cat on the cat coin: the SDK's captured cat record.
  await page.route(/^https:\/\/ord\.cat21\.space\/inscription\//, (r) => r.fulfill(json(
    catInscriptionFixture(catIdOfCat21OrdKey(decodeURIComponent(r.request().url().split('/inscription/')[1])), 0),
  )));
  await page.goto(path, { waitUntil: 'domcontentloaded' });
}

export async function disconnect(page: Page): Promise<void> {
  await page.getByTestId('connected-wallet-button').filter({ visible: true }).click();
  await page.getByTitle('Disconnect your Wallet').filter({ visible: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('LAST_CONNECTED_WALLET'))).toBeNull();
}

/**
 * A 40 000 byte text file of pseudo-random letters (a fixed LCG, so every run
 * is the same file) that compression barely shrinks: a reveal of several
 * thousand vB, so a high fee rate gives a seven- or eight-digit cost.
 */
export function largeTextFile(name: string): { name: string; mimeType: string; buffer: Buffer } {
  const bytes = Buffer.alloc(40_000);
  let x = 21;
  for (let i = 0; i < bytes.length; i++) {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    bytes[i] = 0x21 + (x % 94);
  }
  return { name, mimeType: 'text/plain', buffer: bytes };
}

/** A small text file for the single and batch inscribe forms. */
export function textFile(name: string): { name: string; mimeType: string; buffer: Buffer } {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(`ordpool form check ${name}`) };
}

export const DELEGATE_TARGET = INSCRIPTION_ID;

/** The inscription on the inscribed coin, as the coin card and the notice name it. */
export const INSCRIBED_COIN_INSCRIPTION = INSCRIPTION_ID;
