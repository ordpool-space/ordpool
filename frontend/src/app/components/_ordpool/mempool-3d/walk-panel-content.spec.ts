import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '@app/services/state.service';
import { Transaction } from '@interfaces/electrs.interface';
import { panelContent, PanelLookups, PanelRune } from './walk-panel-content';
import { cachedTransactions, WalkPanelLoader } from './walk-panel-loader';

const mintTx = require('../cube-world/fixtures/tx-rune-mint.json') as Transaction;
const transferTx = require('../cube-world/fixtures/tx-rune-transfer.json') as Transaction;
const catTx = require('../cube-world/fixtures/tx-genesis-cat.json') as Transaction;
const etchingTx = require('../cube-world/fixtures/tx-rune-etching.json') as Transaction;
const inscriptionTx = require('../cube-world/fixtures/tx-inscription-with-runestone.json') as Transaction;

/** ord's entries of the two runes, as captured from our ord instance on 2026-12-25. */
const GOODS: PanelRune = {
  name: 'UNCOMMON•GOODS',
  facts: { block: 1, mints: 186698439, divisibility: 0, symbol: '⧉', terms: { amount: 1, cap: 340282366920938463463374607431768211455n, height: [840000, 1050000], offset: [null, null] } },
};
const DOG: PanelRune = { name: 'DOG•GO•TO•THE•MOON', facts: { block: 840000, mints: 0, divisibility: 5, symbol: '🐕', terms: null } };
const DOG_PILE = { 'DOG•GO•TO•THE•MOON': { amount: 50092994758, divisibility: 5, symbol: '🐕' } };

const refuse = () => Promise.reject(new Error('no answer'));
const HEIGHT = 981557;
const lookups = (change: Partial<PanelLookups> = {}): PanelLookups => ({
  rune: async (block) => (block === 1n ? GOODS : block === 840000n ? DOG : null),
  ordHeight: async () => HEIGHT + 2,
  etching: async () => null,
  outputRunes: async (outpoint) => ({ spent: false, runes: outpoint.endsWith(':0') ? DOG_PILE : {} }),
  catNumber: async () => 0,
  transaction: refuse,
  ...change,
});
const waiting = (tx: Transaction): Transaction => ({ ...tx, status: { confirmed: false } } as Transaction);

describe('what the walk panel says of a transaction', () => {
  beforeAll(() => {
    // jsdom decodes no images: every source counts as loaded, with a size.
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      get() { return this.getAttribute('src'); },
      set(v: string) { this.setAttribute('src', v); setTimeout(() => this.onload?.(new Event('load'))); },
    });
  });

  it('a confirmed mint: minted, with the amount and the symbol', async () => {
    expect(await panelContent(mintTx, HEIGHT, '', lookups())).toEqual({
      title: 'Rune mint', protocol: 'Rune', name: 'UNCOMMON•GOODS', lines: ['Minted: 1\u00a0⧉'], picture: { kind: 'symbol', symbol: '⧉' }, runeBeside: null, complete: true,
    });
  });

  it('a mint in the mempool is an attempt, never a success', async () => {
    const c = await panelContent(waiting(mintTx), null, '', lookups());
    expect(c?.title).toBe('Rune mint attempt');
    expect(c?.lines).toEqual(['Will mint 1\u00a0⧉ once the transaction confirms in a block before 1050000.']);
  });

  it('a mint of a rune whose cap is reached says that nobody can tell', async () => {
    // The same mint, of a rune with a cap: ord's count today says nothing about the count then.
    const capped: PanelRune = { name: 'FULL', facts: { ...GOODS.facts, mints: 5, terms: { amount: 1, cap: 5, height: [null, null], offset: [null, null] } } };
    const { mintContent } = await import('./walk-panel-content');
    const ask = Object.assign(<T>(p: Promise<T>) => p, { again: () => undefined });
    const say = async (rune: PanelRune | null, height: number | 'unconfirmed') =>
      mintContent({ block: 900000n, tx: 7 }, { height, ordHeight: HEIGHT }, lookups({ rune: async () => rune }), ask);
    expect(await say(capped, HEIGHT)).toMatchObject({ title: 'Rune mint attempt', name: 'FULL', lines: ['The rune has reached its cap since, so whether this mint was within it is unknown.'] });
    expect(await say(capped, 'unconfirmed')).toMatchObject({ title: 'Rune mint attempt', lines: ['ord decides whether the mint is valid once the transaction confirms.'] });
    expect(await say(null, HEIGHT)).toMatchObject({ title: 'Rune mint attempt', name: '900000:7', lines: ['No effect: there was no rune with this id.'] });
  });

  it('a transfer names what the output received, as ord indexed it', async () => {
    expect(await panelContent(transferTx, HEIGHT, '', lookups())).toEqual({
      title: 'Rune transfer', protocol: 'Rune', name: 'DOG•GO•TO•THE•MOON', lines: ['Output 0 received 500929.94758\u00a0🐕'], picture: { kind: 'symbol', symbol: '🐕' }, runeBeside: null, complete: true,
    });
  });

  it('shows ¤ only for a rune ord says has no symbol, and no symbol at all where none is known', async () => {
    const bare: PanelRune = { ...GOODS, facts: { ...GOODS.facts, symbol: null } };
    expect(await panelContent(mintTx, HEIGHT, '', lookups({ rune: async () => bare })))
      .toMatchObject({ lines: ['Minted: 1\u00a0¤'], picture: { kind: 'symbol', symbol: '¤' } });
    // ord does not answer for the rune: the mint of UNCOMMON•GOODS follows from the height alone.
    expect(await panelContent(mintTx, HEIGHT, '', lookups({ rune: refuse })))
      .toMatchObject({ title: 'Rune mint', name: 'UNCOMMON•GOODS', lines: ['Minted: 1'], picture: null, complete: false });
    // Two runes in one transfer have no symbol in common.
    const two = { ...DOG_PILE, 'UNCOMMON•GOODS': { amount: 3, divisibility: 0, symbol: '⧉' } };
    expect(await panelContent(transferTx, HEIGHT, '', lookups({ outputRunes: async (outpoint) => ({ spent: false, runes: outpoint.endsWith(':0') ? two : {} }) })))
      .toMatchObject({ title: 'Rune transfer', name: null, picture: null });
    // A waiting transfer of a rune ord does not name.
    expect(await panelContent(waiting(transferTx), null, '', lookups({ rune: refuse }))).toMatchObject({ picture: null });
  });

  it('a transfer in the mempool, or spent since, shows its instructions and claims nothing more', async () => {
    const pending = await panelContent(waiting(transferTx), null, '', lookups());
    expect(pending).toMatchObject({
      title: 'Rune transfer instructions', name: 'DOG•GO•TO•THE•MOON',
      lines: ['Up to 500929.94758\u00a0🐕 to output 0', 'Nothing moves before the transaction confirms.'],
    });
    const spent = await panelContent(transferTx, HEIGHT, '', lookups({ outputRunes: async () => ({ spent: true, runes: {} }) }));
    expect(spent).toMatchObject({ title: 'Rune transfer instructions', lines: ['Up to 500929.94758\u00a0🐕 to output 0'] });
  });

  it('a transfer whose outputs hold nothing says so', async () => {
    const c = await panelContent(transferTx, HEIGHT, '', lookups({ outputRunes: async () => ({ spent: false, runes: {} }) }));
    expect(c).toMatchObject({ title: 'Runestone', lines: ['No output received runes.'] });
  });

  it('without an answer from ord it promises nothing, and is not kept', async () => {
    const c = await panelContent(transferTx, HEIGHT, '', lookups({ rune: refuse, ordHeight: refuse, outputRunes: refuse }));
    expect(c).toMatchObject({ title: 'Rune transfer instructions', name: null, lines: ['Up to 50092994758 base units 840000:3 to output 0'], complete: false });
  });

  it('a cat: its number and the parser\'s picture, and the parser\'s placeholder while it waits', async () => {
    const minted = await panelContent(catTx, 824205, '', lookups());
    expect(minted).toMatchObject({ title: 'Cat #0', protocol: 'CAT-21', lines: ['This transaction minted a cat.'] });
    const asks: string[] = [];
    const pending = await panelContent(waiting(catTx), null, '', lookups({ catNumber: async (id) => { asks.push(id); return 0; } }));
    expect(pending).toMatchObject({ title: 'Cat', lines: ['This transaction will mint a cat once it confirms.'] });
    expect(asks).toEqual([]);
    const { DigitalArtifactsParserService, DigitalArtifactType } = await import('ordpool-parser');
    const image = (tx: Transaction) => (DigitalArtifactsParserService.parse(tx).find((a) => a.type === DigitalArtifactType.Cat21) as unknown as { getImage(): string }).getImage();
    const src = (c: typeof minted) => (c?.picture?.kind === 'image' ? decodeURIComponent(c.picture.src.split(',')[1]) : null);
    expect(src(minted)).toBe(image(catTx));
    expect(src(pending)).toBe(image(waiting(catTx)));
    expect(src(pending)).not.toBe(src(minted));
  });

  it('an inscription wins over the runestone beside it and shows its image from the parser', async () => {
    const c = await panelContent(inscriptionTx, 980455, '', lookups());
    expect(c).toMatchObject({ title: 'Inscription', protocol: 'Inscription', lines: ['image/webp'] });
    expect(c?.picture).toMatchObject({ kind: 'image', src: expect.stringMatching(/^data:image\/webp;base64,/) });
  });

  it('a delegate: the content of the inscription it points to, and none when that cannot be read', async () => {
    const DELEGATE = '618ffb4e23e19566c7567841187a1c424dfd775e4f8cb633a7a3d4836784835f';
    const asked: string[] = [];
    // The captured image inscription stands in for the content under the delegate's id.
    const transaction = async (txid: string) => { asked.push(txid); return { ...inscriptionTx, txid }; };
    const c = await panelContent(etchingTx, 840000, '', lookups({ transaction }));
    expect(asked).toEqual([DELEGATE]);
    expect(c).toMatchObject({ title: 'Inscription', lines: ['Shows the content of another inscription (delegate).'], complete: true });
    expect(c?.picture).toMatchObject({ kind: 'image', src: expect.stringMatching(/^data:image\/webp;base64,/) });
    const lost = await panelContent(etchingTx, 840000, '', lookups());
    expect(lost).toMatchObject({ title: 'Inscription', picture: null, complete: false });
    // Another inscription than the one asked for is never shown as the delegate.
    const wrong = await panelContent(etchingTx, 840000, '', lookups({ transaction: async () => inscriptionTx }));
    expect(wrong?.picture).toBe(null);
  });

  it('names the rune beside an inscription, and calls it new only when ord says it was created', async () => {
    const beside = async (tx: Transaction, height: number | null, change: Partial<PanelLookups> = {}) =>
      (await panelContent(tx, height, '', lookups(change)))?.runeBeside;
    expect(await beside(etchingTx, 840000, { etching: async () => 'DOG•GO•TO•THE•MOON' })).toBe('New rune: DOG•GO•TO•THE•MOON');
    expect(await beside(waiting(etchingTx), null)).toBe('Rune etching: DOG•GO•TO•THE•MOON');
    expect(await beside(etchingTx, 840000, { etching: refuse })).toBe('Rune etching: DOG•GO•TO•THE•MOON');
    // ord knows no rune of this transaction: the protocol rejected it.
    expect(await beside(etchingTx, 840000, { etching: async () => null })).toBe(null);
    // The main artifact is the rune itself: nothing stands beside it.
    expect(await beside(mintTx, HEIGHT)).toBe(null);
  });

  it('nothing before the protocol\'s own window', async () => {
    expect(await panelContent(catTx, 700000, '', lookups())).toBe(null);
  });
});

describe('cachedTransactions', () => {
  it('asks once per transaction, again after a failure, and forgets the oldest', async () => {
    const asked: string[] = [];
    let fail = true;
    const load = cachedTransactions(async (txid) => {
      asked.push(txid);
      if (txid === 'bad' && fail) throw new Error('down');
      return { txid } as Transaction;
    }, undefined, 2);
    await Promise.all([load('a'), load('a')]);
    expect(asked).toEqual(['a']);
    await expect(load('bad')).rejects.toThrow('down');
    fail = false;
    expect((await load('bad')).txid).toBe('bad');
    expect(asked).toEqual(['a', 'bad', 'bad']);
    await load('c');
    await load('a');
    expect(asked).toEqual(['a', 'bad', 'bad', 'c', 'a']);
  });
});

describe('WalkPanelLoader', () => {
  /** The loader with our ord instance and cat21-ord answering what `world` holds at the time. */
  function setUp(world: { ordHeight: number; etching?: string | null }) {
    const asked: string[] = [];
    const answer = <T>(name: string, value: () => T) => () => { asked.push(name); return of(value()); };
    TestBed.configureTestingModule({
      providers: [
        { provide: OrdApiService, useValue: {
          getIndexedHeight: answer('height', () => world.ordHeight),
          getTxEtching: answer('etching', () => world.etching ?? null),
          getRuneLookup: (block: bigint, tx: number, options?: { fresh?: boolean }) => {
            asked.push(`rune ${block}:${tx}${options?.fresh ? ' fresh' : ''}`);
            return of({ rune: null });
          },
        } },
        { provide: cat21Config, useValue: { cat21OrdApiUrl: 'https://cat21-ord.test' } },
        { provide: StateService, useValue: { network: '' } },
      ],
    });
    return { loader: TestBed.inject(WalkPanelLoader), asked };
  }
  const etchingOnly = { ...etchingTx, vin: etchingTx.vin.map((v) => ({ ...v, witness: [] })) } as Transaction;

  it('a rune ord has not reached yet is asked for again, and kept once ord has the block', async () => {
    const world = { ordHeight: 839999, etching: null as string | null };
    const { loader, asked } = setUp(world);
    const load = () => loader.load(etchingOnly.txid, 840000, async () => etchingOnly);
    expect((await load())?.lines).toEqual(['ord decides whether the etching is valid once it has indexed this transaction.']);
    world.ordHeight = 840000;
    world.etching = 'DOG•GO•TO•THE•MOON';
    expect((await load())?.lines[0]).toBe('This transaction created the rune.');
    const before = asked.length;
    expect((await load())?.lines[0]).toBe('This transaction created the rune.');
    expect(asked.length).toBe(before);
  });

  it('reads a mint\'s rune after the height ord has reached, and never from the kept answers: its mint count must be of that block or later', async () => {
    const { loader, asked } = setUp({ ordHeight: HEIGHT });
    await loader.load(mintTx.txid, HEIGHT, async () => mintTx);
    expect(asked).toEqual(['height', 'rune 1:0 fresh']);
  });

  it('a cat without a number yet is asked for again, and kept once it has one', async () => {
    let number: number | null = null;
    let asks = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      asks++;
      return { ok: number !== null, json: async () => ({ id: String(url).split('/').pop(), number }) };
    }) as unknown as typeof fetch;
    try {
      const { loader } = setUp({ ordHeight: 824205 });
      const load = () => loader.load(catTx.txid, 824205, async () => catTx);
      expect((await load())?.title).toBe('Cat');
      number = 0;
      expect((await load())?.title).toBe('Cat #0');
      expect((await load())?.title).toBe('Cat #0');
      expect(asks).toBe(2);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('a mined transaction electrs still calls unconfirmed is not final', async () => {
    let confirmed = false;
    const load = cachedTransactions(async (txid) => ({ txid, status: { confirmed } }) as Transaction, (tx) => !!tx.status.confirmed);
    expect((await load('a')).status.confirmed).toBe(false);
    // The cache drops it right after handing it out.
    await new Promise((r) => setTimeout(r));
    confirmed = true;
    expect((await load('a')).status.confirmed).toBe(true);
    expect((await panelContent(waiting(catTx), 824205, '', lookups()))?.complete).toBe(false);
  });

  it('a waiting rune transaction is asked for again: the rune it names can change meanwhile', async () => {
    expect((await panelContent(waiting(mintTx), null, '', lookups()))?.complete).toBe(false);
    expect((await panelContent(waiting(catTx), null, '', lookups()))?.complete).toBe(true);
  });
});
