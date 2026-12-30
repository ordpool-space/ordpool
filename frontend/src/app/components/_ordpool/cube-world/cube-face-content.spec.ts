import { DigitalArtifactsParserService, DigitalArtifactType, OrdpoolTransactionFlags } from 'ordpool-parser';
import { artifactsShownAt, coinbaseMessage, newspaperCitation, factRows, flowSides, mayCarryArtifact, pickArtifact, protocolsOf } from './cube-face-content';
const inscriptionWithRunestone = require('./fixtures/tx-inscription-with-runestone.json');
const genesisCat = require('./fixtures/tx-genesis-cat.json');
const labitbu = require('./fixtures/tx-labitbu.json');
const genesisCoinbase = require('./fixtures/tx-genesis-coinbase.json');

/** What the cube faces show, on real transactions (fixtures/README.md) and the flag windows. */
describe('cube face content', () => {
  const F = OrdpoolTransactionFlags;

  it('names a protocol only where it can exist: runes from 840000, Labitbu only in its mint window', () => {
    expect(protocolsOf(F.ordpool_rune, 839_999, '')).toEqual([]);
    expect(protocolsOf(F.ordpool_rune, 840_000, '')).toEqual(['Rune']);
    expect(protocolsOf(F.ordpool_labitbu, 908_100, '')).toEqual(['Labitbu']);
    expect(protocolsOf(F.ordpool_labitbu, null, '')).toEqual([]);
    expect(protocolsOf(F.ordpool_inscription | F.ordpool_ots, 980_000, '')).toEqual(['Inscription', 'OpenTimestamps']);
  });

  it('names and picks at any height on a test network, whose blocks the windows do not count', () => {
    for (const network of ['testnet', 'testnet4', 'signet', 'regtest']) {
      expect(protocolsOf(F.ordpool_rune | F.ordpool_cat21, 150, network)).toEqual(['Rune', 'CAT-21']);
      expect(mayCarryArtifact(F.ordpool_inscription, 150, network)).toBe(true);
      expect(pickArtifact([{ type: DigitalArtifactType.Runestone }], 150, network)?.type).toBe(DigitalArtifactType.Runestone);
    }
    expect(pickArtifact([{ type: DigitalArtifactType.Runestone }], 150, '')).toBe(null);
  });

  it('parses the full transaction only when a flag promises an artifact that can exist at the height', () => {
    expect(mayCarryArtifact(F.ordpool_inscription, 767_429, '')).toBe(false);
    expect(mayCarryArtifact(F.ordpool_inscription, 767_430, '')).toBe(true);
    // OpenTimestamps carries nothing to draw.
    expect(mayCarryArtifact(F.ordpool_ots, 980_000, '')).toBe(false);
    expect(mayCarryArtifact(0n, 980_000, '')).toBe(false);
  });

  it('shows the inscription of a transaction whose runestone the parser lists first', () => {
    const list = DigitalArtifactsParserService.parse(inscriptionWithRunestone as never);
    expect(list.map((a) => a.type)).toEqual([DigitalArtifactType.Runestone, DigitalArtifactType.Inscription]);
    expect(pickArtifact(list, 980_455, '')?.type).toBe(DigitalArtifactType.Inscription);
  });

  it('drops an artifact outside its window: before 840000 that transaction has no runestone to name', () => {
    const list = DigitalArtifactsParserService.parse(inscriptionWithRunestone as never);
    expect(artifactsShownAt(list, 800_000, '').map((a) => a.type)).toEqual([DigitalArtifactType.Inscription]);
    expect(pickArtifact(list, 700_000, '')).toBe(null);
  });

  it('shows the cat of a mint without an inscription, and a Labitbu as a Labitbu', () => {
    expect(pickArtifact(DigitalArtifactsParserService.parse(genesisCat as never), 824_205, '')?.type).toBe(DigitalArtifactType.Cat21);
    expect(pickArtifact(DigitalArtifactsParserService.parse(labitbu as never), 908_072, '')?.type).toBe(DigitalArtifactType.Labitbu);
  });

  it('lets an inscription win over a cat or a runestone listed before it, and keeps the parser order otherwise', () => {
    const T = DigitalArtifactType;
    expect(pickArtifact([{ type: T.Cat21 }, { type: T.Inscription }], 900_000, '')?.type).toBe(T.Inscription);
    expect(pickArtifact([{ type: T.Cat21 }, { type: T.Runestone }], 900_000, '')?.type).toBe(T.Cat21);
    expect(pickArtifact([{ type: T.Atomical }, { type: T.Inscription }], 900_000, '')?.type).toBe(T.Atomical);
    expect(pickArtifact([{ type: T.Counterparty }], 900_000, '')?.type).toBe(T.Counterparty);
  });

  it.each([
    [1_250_000, '0.01250000\u00a0BTC'],
    [300_000_000, '3.00000000\u00a0BTC'],
    [1, '1\u00a0sats'],
    [999_999, '999\u00a0999\u00a0sats'],
    [1_000_000, '0.01000000\u00a0BTC'],
  ])('writes a value and a fee of %s sats in sats when small, in BTC with eight decimals from 0.01 BTC on', (sats, shown) => {
    const rows = factRows({ txid: 'x', fee: sats, vsize: 1, value: sats, flags: 0n }, 980_455, '', () => null);
    expect(rows.map((r) => [r.label, r.value])).toEqual([['Fee', shown], ['Size', '1\u00a0vB'], ['Value', shown]]);
  });

  it('lists fee, size, value and the protocols on the facts face', () => {
    const rows = factRows({ txid: 'x', fee: 14_125, vsize: 2_242, value: 41_400_000_000, flags: F.ordpool_rune | F.ordpool_inscription }, 980_455, '', () => null);
    expect(rows).toEqual([
      { label: 'Fee', value: '14\u00a0125\u00a0sats', fiat: null },
      { label: 'Size', value: '2\u00a0242\u00a0vB' },
      { label: 'Value', value: '414.00000000\u00a0BTC', fiat: null },
      { label: 'Carries', value: 'Inscription, Rune' },
    ]);
  });

  it('gives fee and value their fiat half when there is a rate, and the size none', () => {
    const rows = factRows({ txid: 'x', fee: 14_125, vsize: 2_242, value: 41_400_000_000, flags: 0n }, 980_455, '', (sats) => `$${sats / 100}`);
    expect(rows.map((r) => [r.value, r.fiat])).toEqual([['14\u00a0125\u00a0sats', '$141.25'], ['2\u00a0242\u00a0vB', undefined], ['414.00000000\u00a0BTC', '$414000000']]);
  });

  it.each([[8_669.25, '8\u00a0669\u00a0vB'], [9_526.5, '9\u00a0527\u00a0vB'], [140.75, '141\u00a0vB']])('writes a size of %s as a whole number', (vsize, shown) => {
    expect(factRows({ txid: 'x', fee: 1, vsize, value: 1, flags: 0n }, 980_455, '', () => null)[1]).toEqual({ label: 'Size', value: shown });
  });

  it.each([0.5, -1, NaN, Infinity, 2 ** 53, null, undefined, '12'])('leaves out the row of a fee, value or size of %p and keeps the others', (odd) => {
    const half = (sats: number): string => { if (!Number.isSafeInteger(sats) || sats < 0) { throw new Error('no amount'); } return '$1.00'; };
    const labels = (over: object): string[] => factRows({ txid: 'x', fee: 1, vsize: 1, value: 1, flags: 0n, ...over } as Parameters<typeof factRows>[0], 980_455, '', half).map((r) => r.label);
    expect(labels({ fee: odd })).toEqual(['Size', 'Value']);
    expect(labels({ value: odd })).toEqual(['Fee', 'Size']);
    if (![0.5, '12'].includes(odd as never)) { expect(labels({ vsize: odd })).toEqual(['Fee', 'Value']); }
  });

  it('gives the flow bars their share of each side, merging the tail past the limit', () => {
    const f = flowSides([1, 3], [2, 2, 2, 2], 3);
    expect(f.inputs).toEqual({ shares: [0.25, 0.75], count: 2 });
    expect(f.outputs).toEqual({ shares: [0.25, 0.25, 0.5], count: 4 });
    // A side without value (no inputs with a prevout value) splits evenly.
    expect(flowSides([0, 0], [5], 12).inputs.shares).toEqual([0.5, 0.5]);
  });

  it('reads the newspaper the genesis coinbase cites', () => {
    const message = coinbaseMessage(genesisCoinbase.vin[0].scriptsig);
    expect(message).toBe('The Times 03/Jan/2009 Chancellor on brink of second bailout for banks');
    expect(newspaperCitation(message as string)).toEqual({ paper: 'The Times', date: '03/Jan/2009', headline: 'Chancellor on brink of second bailout for banks' });
    expect(newspaperCitation('Mined by someone')).toBe(null);
    // A push of binary bytes is no message: the genesis output's 65-byte public key.
    expect(coinbaseMessage(genesisCoinbase.vout[0].scriptpubkey)).toBe(null);
  });
});
