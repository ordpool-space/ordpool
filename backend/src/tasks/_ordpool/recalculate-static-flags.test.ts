import transactionUtils from '../../api/transaction-utils';
import { TransactionFlags as F } from '../../mempool.interfaces';
import { deviationsOf, STATIC_FLAGS } from './flag-reasons';
import { editFlags } from './mark-run';
import { readStaticFlagOptions, spread } from './recalculate-static-flags';
import { isNonStandardUpstream } from './upstream-standardness';

/** Real transactions with the flags our database held for them, and real ones the rule of Bitcoin Core refuses. Sources are in the files. */
const real = require('../../__tests__/api/test-data/stored-flag-transactions.json');
const policy = require('../../__tests__/api/test-data/core-policy-transactions.json');
const postQuantum = require('../../__tests__/api/test-data/transactions-post-quantum.json');
/** Transaction b10c0000004d of block 850000, which spends and creates outputs of every type, bare multisig among them. */
const everyType = require('../../__tests__/api/test-data/transactions-random.json')[3];

const RANGE = { START: '767505', END: '980655', PAUSE_MS: '50', PAUSE_FROM: '03:20', PAUSE_TO: '04:30', MIN_FREE_GB: '100', DISK_PATH: '/' };
const COMPARE = { MODE: 'compare', SAMPLE: '200', ...RANGE };
const DRY = { MODE: 'dry-run', BITS: 'nonstandard,coinjoin', CONTROL: '930286,980222', ...RANGE };
const WRITE = { MODE: 'write', BITS: 'nonstandard', FLAG_LOG: '/tmp/log.ndjson', ...RANGE };
/** `file` is what stands in HEIGHTS_FILE. */
const read = (env: object, file?: string): unknown => readStaticFlagOptions(env as NodeJS.ProcessEnv, (path) => {
  if (path !== '/tmp/heights.txt' || file === undefined) { throw new Error(`${path} is not there`); }
  return file;
});

describe('the settings of a run over the static flags', () => {
  const both = { start: 767505, end: 980655, pauseMs: 50, dailyPause: { from: '03:20', to: '04:30' }, minFreeBytes: 100e9, diskPath: '/' };
  it('reads them all', () => {
    expect(read(COMPARE)).toEqual({ ...both, write: false, bits: null, sample: 200, source: 'esplora', heights: null, control: [], flagLog: null });
    expect(read({ ...COMPARE, SOURCE: 'bitcoind' })).toMatchObject({ bits: null, source: 'bitcoind' });
    expect(read({ ...COMPARE, SAMPLE: 'all' })).toEqual({ ...both, write: false, bits: null, sample: null, source: 'esplora', heights: null, control: [], flagLog: null });
    expect(read(DRY)).toEqual({ ...both, write: false, bits: ['nonstandard', 'coinjoin'], sample: null, source: 'esplora', heights: null, control: [930286, 980222], flagLog: null });
    expect(read(WRITE)).toEqual({ ...both, write: true, bits: ['nonstandard'], sample: null, source: 'esplora', heights: null, control: [], flagLog: '/tmp/log.ndjson' });
    expect(read({ ...DRY, SOURCE: 'bitcoind' })).toMatchObject({ write: false, source: 'bitcoind' });
    expect(read({ ...WRITE, SOURCE: 'bitcoind' })).toMatchObject({ write: true, source: 'bitcoind' });
  });
  it.each([COMPARE, DRY, WRITE].flatMap((env) => Object.keys(env).map((name) => [env.MODE, name, env] as const)))('refuses %s without %s', (_mode, name, env) => {
    expect(() => read({ ...env, [name]: undefined })).toThrow(new RegExp(name));
  });
  it.each<[object, object, RegExp]>([
    [COMPARE, { BITS: 'nonstandard' }, /BITS has no meaning/], [COMPARE, { FLAG_LOG: '/tmp/log' }, /FLAG_LOG has no meaning/], [COMPARE, { CONTROL: '930286' }, /CONTROL has no meaning/],
    [COMPARE, { SAMPLE: '1' }, /SAMPLE 1 is not between 2/], [COMPARE, { SAMPLE: '213152' }, /not between 2 and the 213151 heights/], [COMPARE, { START: '980656' }, /above END/],
    [COMPARE, { SOURCE: 'electrs' }, /SOURCE is none of esplora bitcoind: electrs/], [DRY, { SOURCE: 'electrs' }, /SOURCE is none of/], [WRITE, { SOURCE: 'electrs' }, /SOURCE is none of/],
    [COMPARE, { HEIGHTS_FILE: '/tmp/heights.txt' }, /HEIGHTS_FILE has no meaning/], [WRITE, { HEIGHTS_FILE: '/tmp/none.txt' }, /none.txt is not there/],
    [DRY, { SAMPLE: '200' }, /SAMPLE belongs to MODE=compare/], [DRY, { BITS: 'nonstandard,cpfp_parent' }, /BITS names cpfp_parent/], [DRY, { BITS: 'ordpool_cat21' }, /BITS names ordpool_cat21/],
    [DRY, { FLAG_LOG: '/tmp/log' }, /keeps no log/], [WRITE, { CONTROL: '930286' }, /CONTROL belongs to a dry run/],
  ])('refuses %j with %j', (env, wrong, message) => {
    expect(() => read({ ...env, ...wrong })).toThrow(message);
  });

  describe.each([DRY, WRITE])('HEIGHTS_FILE with %j', (env) => {
    const heights = (file: string): unknown => (read({ ...env, HEIGHTS_FILE: '/tmp/heights.txt' }, file) as { heights: unknown }).heights;
    it.each([['980222\n930286\n767505\n980655\n'], ['980222\n930286\n767505\n980655']])('takes %j, both ends of the range included', (file) => {
      expect(heights(file)).toEqual(new Set([767505, 930286, 980222, 980655]));
    });
    it.each<[string, RegExp]>([
      ['', /line 1 of HEIGHTS_FILE is not a height: ""/], ['930286\n\n980222\n', /line 2 of HEIGHTS_FILE is not a height: ""/], ['930286\n980222\n\n', /line 3 of HEIGHTS_FILE is not a height: ""/],
      ['930286\r\n980222\r\n', /line 1 .* not a height: "930286\\r"/], ['930286\n980222 \n', /line 2 .* not a height/], ['930286,980222\n', /line 1 .* not a height/], ['930286\n-980222\n', /line 2 .* not a height/], ['930286\n9.8e5\n', /line 2 .* not a height/],
      ['930286\n980222\n930286\n', /line 3 of HEIGHTS_FILE names 930286 a second time/], ['930286\n980222\n0930286\n', /names 930286 a second time/],
      ['930286\n980222\n767504\n', /line 3 of HEIGHTS_FILE names 767504, outside START and END/], ['980656\n', /line 1 of HEIGHTS_FILE names 980656, outside/],
    ])('refuses %j', (file, message) => {
      expect(() => heights(file)).toThrow(message);
    });
  });
  it('refuses a height of CONTROL that HEIGHTS_FILE does not name', () => {
    expect(() => read({ ...DRY, HEIGHTS_FILE: '/tmp/heights.txt' }, '930286\n')).toThrow('CONTROL names 980222, which HEIGHTS_FILE does not');
  });
});

test('a sample is spread evenly over the range and holds both ends', () => {
  expect([...spread(0, 980_000, 5)]).toEqual([0, 245_000, 490_000, 735_000, 980_000]);
  expect([...spread(10, 13, 4)]).toEqual([10, 11, 12, 13]);
});

test('compared is every flag of mempool but the four that depend on more than the transaction', () => {
  const others = Object.keys(F).filter((name) => !name.startsWith('ordpool_') && !(STATIC_FLAGS as readonly string[]).includes(name));
  expect(others.sort()).toEqual(['acceleration', 'cpfp_child', 'cpfp_parent', 'replacement']);
});

describe('deviationsOf', () => {
  const NAMES = [
    ['coinbase', 'nonstandard', 'coinbase'],
    ['anchorSpend', 'nonstandard', 'anchor called unknown'],
    ['dustWithoutFee', 'nonstandard', 'no activation height'],
    ['widerCoinjoin', 'coinjoin', 'wider coinjoin rule'],
  ];
  it.each(NAMES)('%s, as it is stored: %s because of "%s"', (name, flag, reason) => {
    const { tx, height, storedFlags } = real[name];
    expect(deviationsOf(BigInt(storedFlags), tx, height)).toEqual([{ flag, stored: true, reason }]);
  });
  it('an ordinary transaction, as it is stored, has none', () => {
    expect(deviationsOf(BigInt(real.ordinary.storedFlags), real.ordinary.tx, real.ordinary.height)).toEqual([]);
  });

  /** The flags as the backend computes them, taken from the deviations of a transaction that has none stored. */
  const computed = (tx: any, height: number): bigint => deviationsOf(0n, tx, height).reduce((flags, { flag }) => flags | F[flag], 0n);
  const changed = (tx: any, parts: object): any => ({ ...tx, ...parts });
  const { ordinary } = real;
  const withInput = (parts: object, prevout: object = {}): any => changed(ordinary.tx, { vin: [{ ...ordinary.tx.vin[0], ...parts, prevout: { ...ordinary.tx.vin[0].prevout, ...prevout } }] });

  const odd = { scriptpubkey: '51', scriptpubkey_asm: 'OP_PUSHNUM_1', scriptpubkey_type: 'unknown', value: 100_000 };
  const withOutput = (scriptpubkey: string, scriptpubkey_asm: string, scriptpubkey_type: string): any =>
    changed(ordinary.tx, { vout: [...ordinary.tx.vout, { scriptpubkey, scriptpubkey_asm, scriptpubkey_type, value: 100_000 }] });

  it.each<[string, any, number, string]>([
    ['a stack item of 208 bytes', real.largeStackItem.tx, 971_894, 'taproot script path'],
    ['an OP_SUCCESS', policy.opSuccess, 758_737, 'op_success'],
    ['two dust outputs', policy.twoDustOutputs, 953_243, 'more than one dust output'],
    ['synthetic: a script without a type after a dust output', changed(policy.oneDustOutputNoFee, { vout: [...policy.oneDustOutputNoFee.vout, odd] }), 953_243, 'outputs beside a dust output'],
    ['synthetic: an OP_RETURN with an opcode behind it', withOutput('6a61', 'OP_RETURN OP_NOP', 'op_return'), 980_222, 'output without a type'],
    ['synthetic: version 0', changed(ordinary.tx, { version: 0 }), 980_222, 'version below 1'],
    ['synthetic: version 3 in block 863500', changed(ordinary.tx, { version: 3 }), 863_500, 'no activation height'],
    ['synthetic: a P2WSH script above 3600 bytes', changed(withInput({ witness: ['ab'.repeat(3601)] }, { scriptpubkey: `0020${'11'.repeat(32)}`, scriptpubkey_type: 'v0_p2wsh' }), { weight: 4100 }), 980_222, 'witness limits'],
    ['synthetic: Taproot inside P2SH', withInput({ witness: [], scriptsig: `225120${'11'.repeat(32)}` }, { scriptpubkey: `a914${'11'.repeat(20)}87`, scriptpubkey_type: 'p2sh' }), 980_222, 'future witness version in p2sh'],
    ['synthetic: too many sigops', changed(ordinary.tx, { sigops: 16_001 }), 980_222, 'sigops not counted'],
  ])('%s: the mark is missing', (_name, tx, height, reason) => {
    const flags = computed(tx, height);
    expect(flags & F.nonstandard).toBe(F.nonstandard);
    expect(deviationsOf(flags & ~F.nonstandard, tx, height)).toEqual([{ flag: 'nonstandard', stored: false, reason }]);
  });

  const KEY = '88'.repeat(32);
  it.each([
    ['a hybrid key', `514107${KEY.repeat(2)}51ae`, `OP_PUSHNUM_1 OP_PUSHBYTES_65 07${KEY.repeat(2)} OP_PUSHNUM_1 OP_CHECKMULTISIG`],
    ['a key pushed with OP_PUSHDATA1', `514c2102${KEY}51ae`, `OP_PUSHNUM_1 OP_PUSHDATA1 02${KEY} OP_PUSHNUM_1 OP_CHECKMULTISIG`],
  ])("synthetic: upstream's rule marks a multisig with %s", (_name, script, asm) => {
    const tx = withOutput(script, asm, 'multisig');
    const flags = computed(tx, 980_222);
    expect(flags & F.nonstandard).toBe(0n);
    expect(deviationsOf(flags | F.nonstandard, tx, 980_222)).toEqual([{ flag: 'nonstandard', stored: true, reason: 'multisig key upstream does not read' }]);
    // The key explains the mark only where nothing else sets it: here an OP_RETURN with another type name does as well.
    const other = changed(tx, { vout: [...tx.vout, { scriptpubkey: '6a0101', scriptpubkey_asm: '', scriptpubkey_type: 'unknown', value: 0 }] });
    expect(deviationsOf(computed(other, 980_222) | F.nonstandard, other, 980_222)).toEqual([{ flag: 'nonstandard', stored: true, reason: null }]);
  });

  it.each([
    ['an OP_RETURN called unknown', '6a0101', 'unknown'],
    ['a P2PKH called multisig', `76a914${'66'.repeat(20)}88ac`, 'multisig'],
  ])('synthetic: a mark that only a wrong type name of the server sets has no reason: %s', (_name, script, type) => {
    const tx = withOutput(script, '', type);
    const flags = computed(tx, 980_222);
    expect(flags & F.nonstandard).toBe(0n);
    expect(isNonStandardUpstream(tx, 980_222)).toBe(true);
    expect(deviationsOf(flags | F.nonstandard, tx, 980_222)).toEqual([{ flag: 'nonstandard', stored: true, reason: null }]);
  });

  it('a server that called every multisig of a transaction unknown', () => {
    const tx = everyType;
    const flags = computed(tx, tx.status.block_height);
    expect(flags & F.p2ms).toBe(F.p2ms);
    expect(deviationsOf(flags & ~F.p2ms, tx, tx.status.block_height)).toEqual([{ flag: 'p2ms', stored: false, reason: 'multisig called unknown' }]);
  });

  it('the spend of a multisig of 20 keys, as it is stored: electrs calls that output unknown', () => {
    const { tx, height, storedFlags } = real.multisigOf20;
    expect(deviationsOf(BigInt(storedFlags), tx, height)).toEqual([
      { flag: 'nonstandard', stored: true, reason: 'multisig called unknown' }, { flag: 'p2ms', stored: false, reason: 'multisig called unknown' },
    ]);
  });

  it.each([
    [3, '53', null], [15, '5f', null], [16, '60', 'multisig called unknown'], [17, '0111', 'multisig called unknown'],
  ])('synthetic: electrs knows a multisig of up to 15 keys, so the mark on the spend of one of %d (%s) has the reason %s', (keys, number, reason) => {
    const tx = withInput({ witness: [] }, { scriptpubkey: `51${`2102${KEY}`.repeat(keys)}${number}ae`, scriptpubkey_type: 'multisig' });
    const flags = computed(tx, 980_222);
    expect(flags & (F.nonstandard | F.p2ms)).toBe(F.p2ms);
    expect(deviationsOf(flags | F.nonstandard, tx, 980_222)).toEqual([{ flag: 'nonstandard', stored: true, reason }]);
  });

  it('a backend without the post-quantum flag', () => {
    const [tx] = postQuantum;
    const flags = computed(tx, tx.status.block_height);
    expect(flags & F.post_quantum).toBe(F.post_quantum);
    expect(deviationsOf(flags & ~F.post_quantum, tx, tx.status.block_height)).toEqual([{ flag: 'post_quantum', stored: false, reason: 'no post-quantum flag' }]);
    // The other way round no backend stores it, so nothing explains it.
    expect(deviationsOf(BigInt(ordinary.storedFlags) | F.post_quantum, ordinary.tx, ordinary.height)).toEqual([{ flag: 'post_quantum', stored: true, reason: null }]);
  });

  it('synthetic: a server that called an unknown script multisig for its last byte', () => {
    const tx = changed(ordinary.tx, { vout: [{ scriptpubkey: '0102ae', scriptpubkey_asm: '', scriptpubkey_type: 'unknown', value: 100_000 }, ...ordinary.tx.vout] });
    const flags = computed(tx, 980_222);
    expect(deviationsOf(flags | F.p2ms, tx, 980_222)).toEqual([{ flag: 'p2ms', stored: true, reason: 'unknown script called multisig' }]);
    // The last byte alone explains nothing: this one ends in another opcode.
    const other = changed(tx, { vout: [{ ...tx.vout[0], scriptpubkey: '010251' }, ...ordinary.tx.vout] });
    expect(deviationsOf(computed(other, 980_222) | F.p2ms, other, 980_222)).toEqual([{ flag: 'p2ms', stored: true, reason: null }]);
  });

  it('has no reason where no known computation gives the stored value', () => {
    const { tx, height, storedFlags } = ordinary;
    const flags = BigInt(storedFlags);
    expect(deviationsOf(flags | F.nonstandard | F.coinjoin | F.annex, tx, height)).toEqual([
      { flag: 'nonstandard', stored: true, reason: null }, { flag: 'annex', stored: true, reason: null }, { flag: 'coinjoin', stored: true, reason: null },
    ]);
    expect(deviationsOf(flags & ~F.p2wpkh, tx, height)).toEqual([{ flag: 'p2wpkh', stored: false, reason: null }]);
    // A multisig without valid keys is marked under every rule there was, whatever the server calls it.
    const { multisigWithoutValidKeys: keyless } = policy;
    const at = keyless.status.block_height;
    expect(deviationsOf(computed(keyless, at) & ~F.nonstandard, keyless, at)).toEqual([{ flag: 'nonstandard', stored: false, reason: null }]);
    // Too heavy under every rule there was, so the missing mark is not explained by its version.
    const heavy = changed(tx, { version: 0, weight: 400_001 });
    expect(deviationsOf(computed(heavy, height) & ~F.nonstandard, heavy, height)).toEqual([{ flag: 'nonstandard', stored: false, reason: null }]);
  });

  // rbitcoin leaves the text of an inner script above 10,000 bytes out of its answer, bitcoind's transactions always have one.
  it.each<[string, any, number]>([
    ['synthetic: witness limits', changed(withInput({ witness: ['ab'.repeat(10_001)] }, { scriptpubkey: `0020${'11'.repeat(32)}`, scriptpubkey_type: 'v0_p2wsh' }), { weight: 10_500 }), 980_222],
    ['op_success', policy.opSuccess, 758_737],
    ['synthetic: an inscription of more than 10,000 bytes', withInput({ witness: ['11'.repeat(64), `0063${`4d0802${'22'.repeat(520)}`.repeat(20)}68`, `c0${'33'.repeat(32)}`] }, { scriptpubkey: `5120${'11'.repeat(32)}`, scriptpubkey_type: 'v1_p2tr' }), 980_222],
  ])('the text of the inner script decides nothing: %s', (_name, tx, height) => {
    const [bare, full] = [structuredClone(tx), structuredClone(tx)];
    for (const vin of bare.vin) { delete vin.inner_witnessscript_asm; }
    for (const vin of full.vin) { transactionUtils.addInnerScriptsToVin(vin); }
    expect(full.vin.some((vin: any) => vin.inner_witnessscript_asm)).toBe(true);
    expect(computed(bare, height) & (F.nonstandard | F.inscription)).not.toBe(0n);
    expect(computed(bare, height)).toBe(computed(full, height));
  });

  it('says nothing about flags of the surroundings and of the parser', () => {
    const others = F.cpfp_parent | F.cpfp_child | F.replacement | F.acceleration | F.ordpool_cat21 | F.ordpool_inscription;
    expect(deviationsOf(BigInt(ordinary.storedFlags) ^ others, ordinary.tx, ordinary.height)).toEqual([]);
  });
});

test("upstream's rule ends at the first dust output and does not see what follows", () => {
  const dust = policy.oneDustOutputNoFee;
  const odd = { scriptpubkey: '51', scriptpubkey_asm: 'OP_PUSHNUM_1', scriptpubkey_type: 'unknown', value: 100_000 };
  expect(isNonStandardUpstream({ ...dust, vout: [odd, ...dust.vout] }, 953_243)).toBe(true);
  expect(isNonStandardUpstream({ ...dust, vout: [...dust.vout, odd] }, 953_243)).toBe(false);
});

describe('editFlags', () => {
  const text = JSON.stringify([{ txid: 'a', flags: `${F.v2 | F.nonstandard}` }, { txid: 'b', flags: 4 }, { txid: 'c' }]);
  it('changes the named bits only and keeps a number a number', () => {
    const edits = new Map([['a', { set: F.annex, clear: F.nonstandard }], ['b', { set: F.nonstandard, clear: 0n }], ['c', { set: F.annex, clear: 0n }]]);
    const { text: after, changes } = editFlags(text, edits);
    expect(JSON.parse(after)).toEqual([{ txid: 'a', flags: `${F.v2 | F.annex}` }, { txid: 'b', flags: 36 }, { txid: 'c' }]);
    expect(changes).toEqual([['a', `${F.v2 | F.nonstandard}`, `${F.v2 | F.annex}`], ['b', 4, 36]]);
  });
  it('names no change where the bits are right already', () => {
    expect(editFlags(text, new Map([['a', { set: F.nonstandard, clear: F.annex }]]))).toEqual({ text, changes: [] });
  });
});
