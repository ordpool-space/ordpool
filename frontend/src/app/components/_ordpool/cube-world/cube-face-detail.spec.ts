import { CubeFaceDetailLoader, genesisNewspaper } from './cube-face-detail';

const genesisCoinbase = require('./fixtures/tx-genesis-coinbase.json');
const genesisCat = require('./fixtures/tx-genesis-cat.json');

/** What a cube loads of its full transaction, on captured mainnet transactions (fixtures/README.md). */
describe('cube face detail', () => {
  it('draws the genesis coinbase as the newspaper its message cites, and no other transaction', () => {
    expect(genesisNewspaper(genesisCoinbase)).toEqual({
      kind: 'newspaper',
      date: '03/Jan/2009',
      headline: 'Chancellor on brink of second bailout for banks',
      quote: 'The Times 03/Jan/2009 Chancellor on brink of second bailout for banks',
    });
    expect(genesisNewspaper(genesisCat)).toBe(null);
    // A coinbase message outside block 0 is no newspaper.
    expect(genesisNewspaper({ ...genesisCoinbase, status: { ...genesisCoinbase.status, block_height: 1 } })).toBe(null);
  });

  it('gives the genesis coinbase its newspaper and its one output, though its flags promise no artifact', async () => {
    const loader = new CubeFaceDetailLoader(async () => genesisCoinbase, async () => null);
    const d = await loader.load(genesisCoinbase.txid, 0, '', false);
    expect(d.artifact?.kind).toBe('newspaper');
    expect(d.flow).toEqual({ inputs: [], outputs: [5_000_000_000] });
    expect(d.cat).toBe(null);
  });

  it('loads at most two transactions at once', async () => {
    let running = 0;
    let peak = 0;
    const release: Array<() => void> = [];
    const loader = new CubeFaceDetailLoader(() => {
      running++;
      peak = Math.max(peak, running);
      return new Promise((resolve) => release.push(() => { running--; resolve(genesisCat); }));
    }, async () => null);
    const all = [1, 2, 3, 4].map(() => loader.load(genesisCat.txid, 824_205, '', false));
    await Promise.resolve();
    expect(release.length).toBe(2);
    while (release.length) {
      release.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all(all);
    expect(peak).toBe(2);
  });
});
