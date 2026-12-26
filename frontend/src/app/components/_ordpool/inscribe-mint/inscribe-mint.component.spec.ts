/**
 * The component runs against the REAL SDK: `ordpool-sdk/core` is the same code
 * as the main entry minus the stateful service classes, and loads without the
 * wallet connectors' ESM chain that Jest's CJS runner cannot take. The real
 * `InscribeMintOrchestrator`, gate, fee simulator, encoders and funding policy
 * all run here, so a change to any of them reaches these assertions.
 *
 * Faked, and only these, because each is network IO:
 * - ord lookups: `checkInscriptionsExist`, `findRareSatsInOutputs`, `lookupRuneEtching`
 * - electrs and the content scan: the `Cat21Service.getUtxos` and
 *   `UtxoContentScanner.classify` ports handed to the orchestrator
 * - the wallet: `orchestrator.mint` (signing + broadcast)
 * The three service classes are DI tokens only; TestBed supplies the doubles.
 */
type Existence = 'exists' | 'missing' | 'invalid' | 'unknown';
let checkInscriptionsExistImpl = async (ids: ReadonlyArray<string>): Promise<Map<string, Existence>> =>
  new Map(ids.map((id) => [id, 'exists' as Existence]));

// Rare-sat scan (ord /output + /sat). Default: every coin scanned, none rare.
type PickerContentLine = { text: string; title: string | null; href: string | null };
type PickerRow = { utxo: { txid: string; vout: number; value: number }; address: string | null; rareSat: { sat: number; offset: number; rarity: string } | null; status: 'scanned' | 'unknown'; contentLines: PickerContentLine[]; refusal: { code: string; userMessage: string } | null };
/** The options the page last passed to `findRareSatsInOutputs`. */
let lastRareSatOptions: unknown = null;
let findRareSatsInOutputsImpl = async (outputs: ReadonlyArray<{ txid: string; vout: number; value: number }>): Promise<PickerRow[]> =>
  outputs.map((u) => ({ utxo: u, address: ORDINALS_ADDRESS, rareSat: null, status: 'scanned' as const, contentLines: [], refusal: null, warning: null }));

jest.mock('ordpool-sdk', () => {
  const core = jest.requireActual('ordpool-sdk/core');
  // The auto-scan threshold lives beside the stateful scanner, outside /core;
  // read the real constant from that module rather than restating it.
  const scannerModule = jest.requireActual(
    require('path').join(require.resolve('ordpool-sdk/core'), '..', 'cat21-mint', 'utxo-content-scanner.service.js'),
  );
  return {
    ...core,
    AUTO_SCAN_MAX_VALUE_SAT: scannerModule.AUTO_SCAN_MAX_VALUE_SAT,
    // The scan content as a card's assets, from the same module.
    toAssetDetail: scannerModule.toAssetDetail,
    Cat21Service: class Cat21Service {},
    UtxoContentScanner: class UtxoContentScanner {},
    WalletService: class WalletService {},
    checkInscriptionsExist: (ids: ReadonlyArray<string>) => checkInscriptionsExistImpl(ids),
    findRareSatsInOutputs: (outputs: ReadonlyArray<{ txid: string; vout: number; value: number }>, options: unknown) => { lastRareSatOptions = options; return findRareSatsInOutputsImpl(outputs); },
    // No etching link, so panel renders stay deterministic.
    lookupRuneEtching: jest.fn(async () => ({ kind: 'unavailable' as const })),
    // Observed, not replaced: the real functions run and the tests read their arguments.
    validateInscribeOperation: jest.fn(core.validateInscribeOperation),
    simulateInscribeFees: jest.fn(core.simulateInscribeFees),
    assessCompression: jest.fn(core.assessCompression),
  };
});


import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import type { WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';

import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  Cat21Service, InscribeRevealPendingError, UtxoContentScanner, WalletService, assessCompression, revealWeightVerdict, encodeCborDeterministic, simulateInscribeFees, singleAddressCaveat, validateInscribeOperation, formatSats, getDummyKeypair, prepareInscribeFundingInput, toScureNetwork, InscribeInputError, inscribeUserMessage, assetConsentRequest, consentGiven, Network,
  type AssetConsent, type AssetConsentRequest, type CompressionAssessment, type InscribeBroadcastTransport, type InscribeMintOrchestrator, type InscribeSnapshot, type SimulateInscribeFeesResult, type TxnOutput, type UtxoClassification, type WalletInfo,
  readWalletHistory,
} from 'ordpool-sdk';
import { PsbtExportPromptService } from '../psbt-export-prompt/psbt-export-prompt.service';
import { bitcoinNetwork, cat21Config, fundingContentScan } from '@app/services/ordinals/sdk-tokens';

import { InscribeMintComponent, type ViableInscribeSimulation } from './inscribe-mint.component';
import { catUtxoContentOf } from '../cat-utxo-content.spec-util';
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { SafeResourceUrlPipe } from '../safe-url.pipe';
import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';

// Real keys, so the real gate, simulator and taproot derivation accept them.
const PAYMENT_PRIV = new Uint8Array(32).fill(1);
const ORDINALS_PRIV = new Uint8Array(32).fill(2);
const OTHER_PRIV = new Uint8Array(32).fill(3);
const PAYMENT_PUB = secp256k1.getPublicKey(PAYMENT_PRIV, true);
const ORDINALS_PUB = secp256k1.getPublicKey(ORDINALS_PRIV, true);
const PAYMENT_ADDRESS = btc.p2wpkh(PAYMENT_PUB).address as string;
const ORDINALS_ADDRESS = btc.p2tr(ORDINALS_PUB.slice(1)).address as string;
/** A taproot address the connected wallet holds no key for. */
const FOREIGN_TAPROOT = btc.p2tr(secp256k1.getPublicKey(OTHER_PRIV, true).slice(1)).address as string;
/** A valid address on the wrong network for this mainnet page (BIP173 testnet vector). */
const TESTNET_ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

function wallet(over: Partial<WalletInfo> = {}): WalletInfo {
  return {
    type: 'xverse',
    ordinalsAddress: ORDINALS_ADDRESS,
    paymentAddress: PAYMENT_ADDRESS,
    paymentPublicKey: hex.encode(PAYMENT_PUB),
    ordinalsPublicKey: hex.encode(ORDINALS_PUB),
    ...over,
  } as WalletInfo;
}

/** A single-address wallet: one taproot address and key for coins and assets. */
function singleAddressWallet(over: Partial<WalletInfo> = {}): WalletInfo {
  return wallet({
    type: 'unisat' as WalletInfo['type'],
    paymentAddress: ORDINALS_ADDRESS,
    paymentPublicKey: hex.encode(ORDINALS_PUB),
    ...over,
  });
}

function coin(seed: string, value: number, vout = 0): TxnOutput {
  return { txid: seed.repeat(64).slice(0, 64), vout, value, status: { confirmed: true } } as TxnOutput;
}

const validateSpy = validateInscribeOperation as unknown as jest.Mock;
const simulateSpy = simulateInscribeFees as unknown as jest.Mock;

// jsdom's File lacks arrayBuffer(); attach a deterministic one so the
// component's `await file.arrayBuffer()` returns the known bytes.
function makeFile(bytes: Uint8Array, name: string, type: string): File {
  const f = new File([bytes], name, { type });
  (f as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return f;
}

function pngFile(sizeBytes = 8, name = 'test.png'): File {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0x89; bytes[1] = 0x50; bytes[2] = 0x4e; bytes[3] = 0x47;
  return makeFile(bytes, name, 'image/png');
}

/** Highly repetitive text: every codec shrinks it well past the worth-it threshold. */
function textFile(): File {
  return makeFile(new TextEncoder().encode('ordpool '.repeat(500)), 'notes.txt', 'text/plain');
}

function jsFile(): File {
  return makeFile(new Uint8Array([0x2f, 0x2f]), 'evil.js', 'application/javascript');
}

describe('InscribeMintComponent', () => {
  let conversions$: BehaviorSubject<Record<string, number> | null>;
  const liveRate = (): Record<string, number> => ({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
  const redraw = (): void => {
    (component as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
    fixture.detectChanges();
  };
  let component: InscribeMintComponent;
  let fixture: ComponentFixture<InscribeMintComponent>;
  let orchestrator: InscribeMintOrchestrator;
  let walletSubject: BehaviorSubject<WalletInfo | null>;
  /** The electrs port: what `getUtxos` answers for the payment address. */
  let utxos: TxnOutput[];
  /** The content-scan port: verdict per outpoint, `clean` when unlisted. */
  let verdicts: Map<string, UtxoClassification>;
  let setContentSpy: jest.SpyInstance;
  let setBatchSpy: jest.SpyInstance;
  let setWalletSpy: jest.SpyInstance;
  let resetSpy: jest.SpyInstance;
  let mintSpy: jest.SpyInstance;
  /** jsdom has no fetch; the real transport resolves it when it is built. */
  let fetchSpy: jest.Mock;

  /**
   * Hands the component a snapshot that only the wallet can produce (signing
   * progress, a sourced padding coin, resolved parents, a failed mint). The
   * base is the REAL orchestrator's current snapshot and the override is typed
   * `Partial<InscribeSnapshot>`, so a renamed or removed SDK field fails here.
   */
  function emit(over: Partial<InscribeSnapshot>): void {
    (component as unknown as { snap: WritableSignal<InscribeSnapshot> }).snap.set({ ...orchestrator.getSnapshot(), ...over });
  }

  /** Lets the real orchestrator's async UTXO load and recompute settle. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); }
    fixture.detectChanges();
  }

  /**
   * Waits until the orchestrator's recompute for the last change has landed,
   * as a person must before the Inscribe button enables (the component's
   * `repricing` lock).
   */
  async function priced(): Promise<void> {
    for (let i = 0; i < 50 && component.repricing(); i++) { await new Promise((r) => setTimeout(r, 0)); }
    fixture.detectChanges();
  }

  beforeEach(async () => {
    checkInscriptionsExistImpl = async (ids: ReadonlyArray<string>) =>
      new Map(ids.map((id) => [id, 'exists' as Existence]));
    findRareSatsInOutputsImpl = async (outputs) =>
      outputs.map((u) => ({ utxo: u, address: ORDINALS_ADDRESS, rareSat: null, status: 'scanned' as const, contentLines: [], refusal: null, warning: null }));
    validateSpy.mockClear();
    simulateSpy.mockClear();
    utxos = [];
    verdicts = new Map();

    conversions$ = new BehaviorSubject<Record<string, number> | null>(null);
    walletSubject = new BehaviorSubject<WalletInfo | null>(null);
    fetchSpy = jest.fn(async () => { throw new Error('unexpected network call'); });
    (globalThis as { fetch?: unknown }).fetch = fetchSpy;

    const cat21 = {
      getUtxos: jest.fn((_: string) => of(utxos)),
      mempoolApiUrl: 'http://electrs.test.invalid',
    };
    const walletService = {
      connectedWallet$: walletSubject.asObservable(),
      requestWalletConnect: jest.fn(),
    };
    const scanner = {
      states$: new BehaviorSubject(new Map()),
      autoScan: jest.fn(),
      reset: jest.fn(),
      scan: () => of(null),
      classify: async (outpoint: string): Promise<UtxoClassification> => verdicts.get(outpoint) ?? 'clean',
      // What sits on a coin the inscription spends (its funding coin's first sat among them), as the real scanner reads it for the same verdict.
      inspectCatUtxo: async (outpoint: string) => catUtxoContentOf(outpoint, verdicts.get(outpoint) ?? 'clean'),
    };
    const stateService = {
      recommendedFees$: of({ fastestFee: 5, halfHourFee: 4, hourFee: 3, economyFee: 2, minimumFee: 1 }),
      // The live fiat rate; null unless a test sends one, and the form then shows sats alone.
      conversions$,
      fiatCurrency$: of('USD'),
      // Read by the real `relativeUrl` pipe on the asset links.
      network: 'mainnet',
      env: { ROOT_NETWORK: '', BASE_MODULE: 'ordpool' },
    };
    const seo = { setTitle: jest.fn(), setDescription: jest.fn() };

    await TestBed.configureTestingModule({
      declarations: [InscribeMintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent, RelativeUrlPipe],
      imports: [...ORDPOOL_FORMAT_PIPES, SafeResourceUrlPipe],
      providers: [
        { provide: Cat21Service, useValue: cat21 },
        { provide: UtxoContentScanner, useValue: scanner },
        { provide: WalletService, useValue: walletService },
        { provide: cat21Config, useValue: { ordApiUrl: 'https://ord.example', cat21OrdApiUrl: 'https://cat21-ord.example' } },
        { provide: bitcoinNetwork, useValue: 'mainnet' },
        { provide: StateService, useValue: stateService },
        { provide: SeoService, useValue: seo },
      ],
      schemas: [require('@angular/core').NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(InscribeMintComponent);
    component = fixture.componentInstance;
    // The real orchestrator the component constructed. Spies call through,
    // except `mint`, which is the wallet: signing and broadcast.
    orchestrator = (component as unknown as { orchestrator: InscribeMintOrchestrator }).orchestrator;
    setContentSpy = jest.spyOn(orchestrator, 'setContent');
    setBatchSpy = jest.spyOn(orchestrator, 'setBatch');
    setWalletSpy = jest.spyOn(orchestrator, 'setWallet');
    resetSpy = jest.spyOn(orchestrator, 'reset');
    mintSpy = jest.spyOn(orchestrator, 'mint').mockResolvedValue(
      { commitTxId: 'c'.repeat(64), revealTxId: 'r'.repeat(64) } as Awaited<ReturnType<InscribeMintOrchestrator['mint']>>,
    );
    fixture.detectChanges();
  });

  it('sends commit and reveal through a package transport on our own electrs', async () => {
    // The real transport, asked for its dry run: the request must reach our
    // electrs' package endpoint, nowhere else.
    const { transport } = (orchestrator as unknown as { deps: { transport: InscribeBroadcastTransport } }).deps;
    fetchSpy.mockResolvedValueOnce({ ok: true, status: 200, text: async () => '[]' });
    await transport.testPackage(['00', '11']).catch(() => undefined);
    expect(fetchSpy.mock.calls[0][0]).toBe('http://electrs.test.invalid/api/txs/test');
  });

  it('reads a PNG file → content-type image/png and sets orchestrator content', async () => {
    await (component as any).handleFile(pngFile());
    expect(component.pickedFile?.contentType).toBe('image/png');
    expect(setContentSpy).toHaveBeenCalledWith(expect.objectContaining({ source: expect.objectContaining({ kind: 'file', contentType: 'image/png' }) }));
    expect(component.fileError).toBe('');
  });

  it('blocks JavaScript MIME → fileError set, no content pushed', async () => {
    await (component as any).handleFile(jsFile());
    expect(component.pickedFile).toBeNull();
    expect(component.fileError).toContain("can't be inscribed");
    // setContent only ever called with null on the reject path
    expect(setContentSpy).not.toHaveBeenCalledWith(expect.objectContaining({ contentType: expect.stringContaining('javascript') }));
  });

  it('refuses a file over 350 KB → fileError, no content', async () => {
    await (component as any).handleFile(pngFile(350_001));
    expect(component.pickedFile).toBeNull();
    expect(component.fileError).toContain('350');
  });

  it('falls back to application/octet-stream for unknown bytes', async () => {
    const unknown = makeFile(new Uint8Array([0, 1, 2, 3, 4]), 'blob.bin', '');
    await (component as any).handleFile(unknown);
    expect(component.pickedFile?.contentType).toBe('application/octet-stream');
  });

  describe('the choice that counts is the last one', () => {
    type Privates = {
      handleFile(f: File): Promise<void>;
      addBatchFiles(f: File[]): Promise<void>;
    };
    const priv = (): Privates => component as unknown as Privates;
    const compress = assessCompression as unknown as jest.Mock;
    const content = () => orchestrator.getSnapshot().content;
    const bodyOf = (): Uint8Array | undefined => (content()?.source as { body?: Uint8Array } | undefined)?.body;
    const typeOf = (): string | undefined => (content()?.source as { contentType?: string } | undefined)?.contentType;

    /** A promise the test settles by hand. */
    function gate(): { wait: Promise<void>; open: () => void; fail: () => void } {
      let open!: () => void; let fail!: () => void;
      const wait = new Promise<void>((res, rej) => { open = res; fail = () => rej(new Error('unreadable')); });
      return { wait, open, fail };
    }
    /** The next compression waits for the gate, then answers with the gzipped body. */
    function slowCompression(): ReturnType<typeof gate> {
      const g = gate();
      compress.mockImplementationOnce(async (bytes: Uint8Array) => { await g.wait; return gzipAssessment(bytes); });
      return g;
    }
    /** A file whose bytes arrive when the gate opens. */
    function slowFile(file: File): { file: File; open: () => void; fail: () => void } {
      const g = gate();
      const read = file.arrayBuffer.bind(file);
      (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () => { await g.wait; return read(); };
      return { file, open: g.open, fail: g.fail };
    }

    it('a slower first file never lands under the second one', async () => {
      const slow = slowCompression();
      const first = priv().handleFile(textFile());
      await settle();
      await priv().handleFile(pngFile());
      slow.open();
      await first;
      expect(component.pickedFile?.name).toBe('test.png');
      expect(component.compression?.worthIt ?? false).toBe(false);
      expect(typeOf()).toBe('image/png');
      expect(Array.from(bodyOf() ?? []).slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
      expect(content()?.contentEncoding).toBeUndefined();
    });

    it('a first file whose compression fails late changes nothing on the second one', async () => {
      const g = gate();
      compress.mockImplementationOnce(async () => { await g.wait; });
      const first = priv().handleFile(pngFile(8, 'first.png'));
      await settle();
      gzipAssessmentOnce();
      await priv().handleFile(textFile());
      g.fail();
      await first;
      expect(component.pickedFile?.name).toBe('notes.txt');
      expect(component.isCompressed).toBe(true);
      expect(content()?.contentEncoding).toBeDefined();
    });

    it('a first file that turns out unreadable late leaves the second one and shows no error', async () => {
      const slow = slowFile(textFile());
      const first = priv().handleFile(slow.file);
      await priv().handleFile(pngFile());
      slow.fail();
      await first;
      expect(component.fileError).toBe('');
      expect(component.pickedFile?.name).toBe('test.png');
      expect(typeOf()).toBe('image/png');
    });

    it('a first file that is refused late says nothing about the second one', async () => {
      const slow = slowFile(jsFile());
      const first = priv().handleFile(slow.file);
      await priv().handleFile(pngFile());
      slow.open();
      await first;
      expect(component.fileError).toBe('');
      expect(component.pickedFile?.name).toBe('test.png');
    });

    it('until the new file is ready there is nothing to inscribe', async () => {
      gzipAssessmentOnce();
      await priv().handleFile(textFile());
      expect(component.isCompressed).toBe(true);
      expect(content()).not.toBeNull();
      const slow = slowCompression();
      const second = priv().handleFile(pngFile());
      expect(component.pickedFile).toBeNull();
      expect(component.compression).toBeNull();
      expect(component.isCompressed).toBe(false);
      expect(content()).toBeNull();
      await settle();
      // Read, but not compressed yet; an edit of the note in between changes nothing.
      component.noteControl.setValue('a note');
      expect(component.hasContent).toBe(false);
      expect(component.mintDisabled).toBe(true);
      expect(content()).toBeNull();
      slow.open();
      await second;
      expect(typeOf()).toBe('image/png');
    });

    describe('the note while a file is read', () => {
      const note = (id: string): string | null => {
        redraw();
        const e = (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`);
        return e && (e.textContent ?? '').trim();
      };
      const file = (): string | null => note('inscribe-reading');
      const batch = (): string | null => note('inscribe-batch-reading');

      it('stands from the choice until the file is ready, announced as a status', async () => {
        expect(file()).toBe('');
        const slow = slowCompression();
        const reading = priv().handleFile(textFile());
        expect(file()).toBe('Reading the file…');
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="inscribe-reading"]')?.getAttribute('role')).toBe('status');
        await settle();
        expect(file()).toBe('Reading the file…');
        slow.open();
        await reading;
        // The dropzone shows the file now, the note is gone with the empty state.
        expect(note('inscribe-file-name')).toMatch(/\S/);
        expect(file()).toBeNull();
      });

      it.each([['a refused file', jsFile], ['a file over the cap', () => pngFile(350_001)]])('ends with the error for %s', async (_name, make) => {
        await priv().handleFile(make());
        expect(component.fileError).not.toBe('');
        expect(file()).toBe('');
      });

      it('ends with the error for an unreadable file', async () => {
        const slow = slowFile(pngFile());
        const reading = priv().handleFile(slow.file);
        slow.fail();
        await reading;
        expect(component.fileError).toContain('Could not read');
        expect(file()).toBe('');
      });

      it('an earlier file that finishes does not end the note of the later one', async () => {
        const one = slowFile(pngFile(8, 'one.png')); const two = slowFile(pngFile(8, 'two.png'));
        const first = priv().handleFile(one.file); const second = priv().handleFile(two.file);
        one.open();
        await first;
        expect(file()).toBe('Reading the file…');
        two.open();
        await second;
        // The dropzone shows the file now, the note is gone with the empty state.
        expect(note('inscribe-file-name')).toMatch(/\S/);
        expect(file()).toBeNull();
      });

      it('"Inscribe another" ends it', () => {
        void priv().handleFile(slowFile(pngFile()).file);
        component.inscribeAnother();
        expect(file()).toBe('');
      });

      it('batch: stands until the last of two choices is read, and clearing ends it', async () => {
        component.selectMode('batch');
        expect(batch()).toBe('');
        const one = slowFile(pngFile(8, 'one.png')); const two = slowFile(pngFile(8, 'two.png'));
        const first = priv().addBatchFiles([one.file]); const second = priv().addBatchFiles([two.file]);
        expect(batch()).toBe('Reading the files…');
        one.open();
        await first;
        expect(batch()).toBe('Reading the files…');
        two.open();
        await second;
        expect(batch()).toBe('');
        const three = slowFile(pngFile(8, 'three.png'));
        const third = priv().addBatchFiles([three.file]);
        component.clearBatch();
        expect(batch()).toBe('');
        const four = slowFile(pngFile(8, 'four.png'));
        const fourth = priv().addBatchFiles([four.file]);
        three.open();
        await third;
        expect(batch()).toBe('Reading the files…');
        four.open();
        await fourth;
        expect(batch()).toBe('');
      });
    });

    const leaving: Array<[string, () => void]> = [
      ['removing the file', () => component.clearFile()],
      ['switching to a delegate', () => component.selectMode('delegate')],
      ['switching to a batch', () => component.selectMode('batch')],
      ['"Inscribe another"', () => component.inscribeAnother()],
    ];
    it.each(leaving)('%s also ends a file still being read', async (_name, leave) => {
      const slow = slowCompression();
      const first = priv().handleFile(textFile());
      await settle();
      leave();
      slow.open();
      await first;
      expect(component.pickedFile).toBeNull();
      expect(component.compression).toBeNull();
      expect(content()).toBeNull();
    });

    const leavingBatch: Array<[string, () => void]> = [
      ['clearing the batch', () => component.clearBatch()],
      ['leaving the batch', () => { component.selectMode('file'); component.selectMode('batch'); }],
      ['"Inscribe another"', () => component.inscribeAnother()],
    ];
    it.each(leavingBatch)('%s also ends batch files still being read', async (_name, leave) => {
      component.selectMode('batch');
      const slow = slowFile(pngFile(8, 'late.png'));
      const adding = priv().addBatchFiles([slow.file]);
      leave();
      slow.open();
      await adding;
      expect(component.batchFiles).toEqual([]);
      expect(orchestrator.getSnapshot().batch).toBeNull();
    });

    it('batch files appear together, and what is shown is what would be inscribed', async () => {
      component.selectMode('batch');
      const slow = slowFile(pngFile(8, 'b.png'));
      const adding = priv().addBatchFiles([pngFile(8, 'a.png'), slow.file]);
      await settle();
      expect(component.batchFiles.length).toBe(orchestrator.getSnapshot().batch?.inscriptions.length ?? 0);
      slow.open();
      await adding;
      expect(component.batchFiles.map((f) => f.name)).toEqual(['a.png', 'b.png']);
      expect(orchestrator.getSnapshot().batch?.inscriptions.length).toBe(2);
    });

    describe('the chosen sat', () => {
      const DELEGATE = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
      const otherWallet = (): WalletInfo => wallet({ ordinalsAddress: FOREIGN_TAPROOT, ordinalsPublicKey: hex.encode(secp256k1.getPublicKey(OTHER_PRIV, true)) });
      const rareRow = (): PickerRow => ({
        utxo: coin('9', 10_000), address: ORDINALS_ADDRESS, rareSat: { sat: 5, offset: 900, rarity: 'rare' }, status: 'scanned', contentLines: [], refusal: null,
      });
      beforeEach(() => {
        walletSubject.next(wallet());
        component.switchInscribeMode('delegate');
        component.onDelegateIdChange(DELEGATE);
        findRareSatsInOutputsImpl = async () => [rareRow()];
      });

      it('does not come back with the first account after a switch', async () => {
        await component.scanForRareSats(ORDINALS_ADDRESS);
        component.pickRareSat(component.rareSatCandidates[0]);
        expect(content()?.satTarget?.kind).toBe('in-utxo');
        walletSubject.next(otherWallet());
        expect(component.selectedRareSat).toBeNull();
        expect(content()).not.toBeNull();
        expect(content()?.satTarget).toBeUndefined();
        walletSubject.next(wallet());
        component.noteControl.setValue('a note');
        expect(content()?.satTarget).toBeUndefined();
      });

      it('clearRareSat drops the target even when no row is selected', async () => {
        await component.scanForRareSats(ORDINALS_ADDRESS);
        component.pickRareSat(component.rareSatCandidates[0]);
        component.selectedRareSat = null;
        component.clearRareSat();
        expect(content()?.satTarget).toBeUndefined();
      });

      it('a scan for the first account does not fill the list of the second', async () => {
        const g = gate();
        findRareSatsInOutputsImpl = async () => { await g.wait; return [rareRow()]; };
        const scanning = component.scanForRareSats(ORDINALS_ADDRESS);
        await settle();
        walletSubject.next(otherWallet());
        expect(component.rareSatLoading).toBe(false);
        g.open();
        await scanning;
        expect(component.rareSatRows).toBeNull();
      });

      it('a scan that fails late shows no error on the second account', async () => {
        const g = gate();
        findRareSatsInOutputsImpl = async () => { await g.wait; return []; };
        const scanning = component.scanForRareSats(ORDINALS_ADDRESS);
        await settle();
        walletSubject.next(otherWallet());
        g.fail();
        await scanning;
        expect(component.rareSatError).toBe('');
      });
    });
  });

  it('runs the gate before minting; ok → orchestrator.mint()', async () => {
    await (component as any).handleFile(pngFile());
    await priced();
    component.inscribe(wallet());
    expect(validateSpy.mock.results[0].value).toEqual(expect.objectContaining({ ok: true }));
    expect(mintSpy).toHaveBeenCalled();
    expect(component.mintGateError).toBe('');
  });

  describe('what an attempt leaves for the list below the form', () => {
    /** What `mint` leaves in the storage. A confirmed entry, because that one needs no transaction bytes. */
    const signs = (history: WalletHistoryService, commit: string): void => {
      mintSpy.mockImplementationOnce(async () => {
        const kept = readWalletHistory(await history.stores.storage.load());
        await history.stores.storage.save([{
          v: 2, kind: 'inscribe', createdAt: 1, recipients: [ORDINALS_ADDRESS], payer: PAYMENT_ADDRESS, status: 'confirmed', commitInputs: null,
          commit: { txid: commit, hex: null }, reveal: { txid: 'e'.repeat(64), hex: null }, inscriptionIds: [`${'e'.repeat(64)}i0`],
        }, ...kept]);
        return { commitTxId: commit, revealTxId: 'e'.repeat(64) };
      });
    };
    let history: WalletHistoryService;
    beforeEach(() => { localStorage.clear(); history = TestBed.inject(WalletHistoryService); });
    afterEach(() => localStorage.clear());
    const over = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

    it('an inscribe that went out is noted as sent, by its commit', async () => {
      const noted = jest.spyOn(history, 'attemptSucceeded');
      await (component as any).handleFile(pngFile());
      await priced();
      component.inscribe(wallet());
      await over();
      expect(noted.mock.calls).toEqual([['c'.repeat(64)]]);
    });

    it('one file: the entry is listed with its name', async () => {
      await (component as any).handleFile(pngFile(8, 'one.png'));
      await priced();
      signs(history, 'a'.repeat(64));
      component.inscribe(wallet());
      await over();
      expect(history.entries().map((e) => e.kind)).toEqual(['inscribe']);
      expect(history.fileNames()).toEqual({ ['a'.repeat(64)]: 'one.png' });
    });

    it.each<[string, () => Error, string[]]>([
      ['nobody knows whether the first transaction is out', () => new InscribeInputError('commit-outcome-unknown', 'why', 'told'), []],
      ['the second transaction is left to the button, noted before the list is read', () => new InscribeRevealPendingError({
        commitTxId: 'a'.repeat(64), revealTxId: 'e'.repeat(64), commitAddress: 'bc1pcommit', commitHex: '02', revealHex: '02',
        ephemeral: { privKey: new Uint8Array(32), pubkeyXonly: new Uint8Array(32) }, reason: 'no answer', kept: true,
      }), ['a'.repeat(64)]],
    ])('a failed attempt is handed over as failed: %s', async (_, failure, stranded) => {
      const seen: string[][] = [];
      jest.spyOn(history, 'attemptFailed').mockImplementation(async () => { seen.push(history.stranded().map((r) => r.commitTxId)); });
      await (component as any).handleFile(pngFile());
      await priced();
      mintSpy.mockImplementationOnce(async () => { throw failure(); });
      component.inscribe(wallet());
      await over();
      expect(seen).toEqual([stranded]);
    });

    it('a batch: the first name and how many more; the next attempt does not inherit it', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png'), pngFile(8, 'b.png'), pngFile(8, 'c.png')]);
      await priced();
      signs(history, 'a'.repeat(64));
      component.inscribe(wallet());
      await over();
      expect(history.fileNames()).toEqual({ ['a'.repeat(64)]: 'a.png and 2 more' });
      signs(history, 'b'.repeat(64));
      await orchestrator.mint();
      await history.reload();
      expect(history.entries()).toHaveLength(2);
      expect(history.fileNames()).toEqual({ ['a'.repeat(64)]: 'a.png and 2 more' });
    });
  });

  it('gate rejection → mintGateError set, mint NOT called', async () => {
    await (component as any).handleFile(pngFile());
    // A testnet recipient on this mainnet page: the real gate refuses it.
    await priced();
    component.inscribe(wallet({ ordinalsAddress: TESTNET_ADDRESS }));
    expect(mintSpy).not.toHaveBeenCalled();
    expect(component.mintGateError).toContain('recipient-wrong-network');
  });

  it('single-address wallet → gate ownPaymentAddress is undefined', async () => {
    await (component as any).handleFile(pngFile());
    await priced();
    component.inscribe(singleAddressWallet());
    const cfg = validateSpy.mock.calls[0][0].config;
    expect(cfg.ownPaymentAddress).toBeUndefined();
  });

  it('dual-address wallet → gate ownPaymentAddress is the payment address', async () => {
    await (component as any).handleFile(pngFile());
    await priced();
    component.inscribe(wallet());
    const cfg = validateSpy.mock.calls[0][0].config;
    expect(cfg.ownPaymentAddress).toBe(PAYMENT_ADDRESS);
  });

  it('derives the inscription id as revealTxId + i0', () => {
    expect(component.inscriptionId('r'.repeat(64))).toBe('r'.repeat(64) + 'i0');
  });

  it('inscribeAnother resets orchestrator + local file state', () => {
    component.pickedFile = { name: 'x', bytes: new Uint8Array(1), contentType: 'image/png', sizeBytes: 1 };
    component.inscribeAnother();
    expect(resetSpy).toHaveBeenCalled();
    expect(component.pickedFile).toBeNull();
  });

  // ---- Compression (native gzip) ------------------------------------------

  /**
   * jsdom lacks the platform codec the SDK compresses with (`Blob.stream`,
   * `CompressionStream`, `Response`), so a worth-it assessment is built here:
   * the SDK's own type, with the body gzipped by Node's zlib. Image types never
   * reach a codec, so the not-worth-it path runs the real function.
   */
  function gzipAssessment(bytes: Uint8Array): CompressionAssessment {
    const compressed = new Uint8Array(require('zlib').gzipSync(bytes));
    return {
      worthIt: true, bestEncoding: 'gzip', originalSize: bytes.length, compressedSize: compressed.length,
      savedBytes: bytes.length - compressed.length,
      savedPercent: Math.round(((bytes.length - compressed.length) / bytes.length) * 100),
      compressed,
    };
  }
  function gzipAssessmentOnce(): void {
    (assessCompression as unknown as jest.Mock).mockImplementationOnce(async (bytes: Uint8Array) => gzipAssessment(bytes));
  }

  it('worthIt → toggle on by default, compressed body + the winning content_encoding', async () => {
    gzipAssessmentOnce();
    await (component as any).handleFile(textFile());
    const assessment = component.compression;
    expect(assessment?.worthIt).toBe(true);
    expect(component.compressEnabled).toBe(true);
    expect(component.isCompressed).toBe(true);
    expect(component.activeContentEncoding).toBe(assessment?.bestEncoding);
    const last = lastContent();
    expect(last.source.body).toBe(assessment?.compressed);
    expect(last.source.body.length).toBeLessThan(component.pickedFile?.sizeBytes ?? 0);
    expect(last.contentEncoding).toBe(assessment?.bestEncoding);
  });

  // A reveal too heavy to relay says so before the click: the SDK's verdict
  // (revealWeight.tooHeavy) with its userMessage, as one line above the button.
  // ordpool-sdk 5857c66: a coin the inscription spends for its own sake (the
  // sat source, a parent) that carries more is refused before anything is
  // built: resolvedFundingStatus null, actionInputRefusal set. The button is
  // off and the SDK's sentence stands above it; never "Checking your coins".
  // ordpool-sdk 6002322: what an inscription moves off the coins it spends for
  // its own sake is confirmed, one checkbox per request. On /inscribe the real
  // SDK reaches one request (a reinscription, funding-cause spec); two
  // requests (sat source and padding) are built here with the SDK's own
  // assetConsentRequest, and "all confirmed" is the SDK's consentGiven over
  // exactly the tokens the page hands to setAssetConsents.
  describe('asset consent: one checkbox per request', () => {
    const fee = { kind: 'fee' as const, vout: null, script: null, address: null };
    const elsewhere = { kind: 'other' as const, vout: 1, script: '0014' + '11'.repeat(20), address: 'bcrt1qzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3hje8rl' };
    const twoRequests = (): AssetConsentRequest[] => [
      assetConsentRequest({ network: Network.Regtest, action: 'inscribe', role: 'sat-source', outpoint: 'a'.repeat(64) + ':0', reason: 'action-input-carries-assets', items: [{ kind: 'inscription', text: 'Inscription ' + 'c'.repeat(64) + 'i0', id: 'c'.repeat(64) + 'i0', link: { kind: 'inscription', ref: 'c'.repeat(64) + 'i0' }, destination: elsewhere }], unchecked: null, moreRareSats: null, reinscription: null }),
      assetConsentRequest({ network: Network.Regtest, action: 'inscribe', role: 'padding', outpoint: 'b'.repeat(64) + ':1', reason: 'action-input-carries-assets', items: [{ kind: 'cat', text: 'Cat #12', id: 'd'.repeat(64), link: { kind: 'cat', ref: '12' }, destination: fee }], unchecked: null, moreRareSats: null, reinscription: null }),
    ];
    let requests: AssetConsentRequest[];
    let handed: AssetConsent[][];

    /** Show `requests`, each confirmed exactly when the SDK's consentGiven says so for `consents`. */
    function show(consents: ReadonlyArray<AssetConsent>): void {
      emit({ assetConsentRequests: requests, assetConsentGiven: requests.every((r) => consentGiven(r, consents)) });
      fixture.detectChanges();
    }

    beforeEach(async () => {
      utxos = [coin('a', 100_000)];
      walletSubject.next(wallet());
      fixture.detectChanges();
      await settle();
      await (component as any).handleFile(pngFile());
      await settle();
      await priced();
      expect(component.fundingCta().kind).toBe('ready');
      requests = twoRequests();
      handed = [];
      jest.spyOn(orchestrator, 'setAssetConsents').mockImplementation((consents) => { handed.push([...consents]); show(consents); });
      show([]);
    });

    const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const box = (i: number): HTMLInputElement => el().querySelector(`[data-testid="inscribe-consent-check-${i}"]`) as HTMLInputElement;
    const button = (): HTMLButtonElement => el().querySelector('[data-testid="inscribe-btn"]') as HTMLButtonElement;

    it('two requests are two checkboxes, both unticked, each labelled with its statements word for word, one line each', () => {
      expect(el().querySelectorAll('[data-testid^="inscribe-consent-check-"]').length).toBe(2);
      expect([box(0).checked, box(1).checked]).toEqual([false, false]);
      for (const [i, r] of requests.entries()) {
        const lines = Array.from(el().querySelectorAll(`[data-testid="inscribe-consent-${i}"] [data-testid="inscribe-consent-statement"]`)).map((e) => (e.textContent ?? '').trim());
        expect(lines).toEqual(r.statements);
      }
      expect(button().disabled).toBe(true);
    });

    it('one tick is not enough; the button enables only with both, and unticking locks it again', () => {
      box(0).click();
      fixture.detectChanges();
      expect(handed[handed.length - 1]).toEqual([{ token: requests[0].token }]);
      expect(button().disabled).toBe(true);
      box(1).click();
      fixture.detectChanges();
      expect(handed[handed.length - 1]).toEqual([{ token: requests[0].token }, { token: requests[1].token }]);
      expect(button().disabled).toBe(false);
      box(0).click();
      fixture.detectChanges();
      expect(handed[handed.length - 1]).toEqual([{ token: requests[1].token }]);
      expect(button().disabled).toBe(true);
    });

    it('a question that leaves the page takes its tick along: back again, it is asked again', () => {
      const given: AssetConsent[][] = [];
      jest.spyOn(orchestrator, 'setAssetConsents').mockImplementation((consents) => { given.push([...consents]); });
      box(0).click();
      expect(given).toEqual([[{ token: requests[0].token }]]);
      emit({ assetConsentRequests: [], assetConsentGiven: true });
      fixture.detectChanges();
      expect(box(0)).toBeNull();
      expect(given[given.length - 1]).toEqual([]);
      show(given[given.length - 1]);
      expect([box(0).checked, box(1).checked]).toEqual([false, false]);
      expect(button().disabled).toBe(true);
    });

    it('the checkboxes stand before the button', () => {
      const consent = el().querySelector('[data-testid="inscribe-consent"]');
      expect(consent && (consent.compareDocumentPosition(button()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    });
  });

  it('a refused action input turns Inscribe off and shows the SDK sentence above it, without minting', async () => {
    walletSubject.next(wallet());
    await (component as any).handleFile(pngFile());
    await settle();
    const userMessage = 'The coin holding the sat you picked also carries other assets, so it cannot be inscribed onto.';
    emit({
      resolvedFundingStatus: null,
      actionInputRefusal: { role: 'sat-source', outpoint: 'a'.repeat(64) + ':0', code: 'action-input-carries-assets', userMessage, userMessageCounts: [], assets: null },
      userMessage,
    });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(component.fundingCta().kind).toBe('blocked');
    expect((el.querySelector('[data-testid="inscribe-blocked-reason"]')?.textContent ?? '').trim()).toBe(userMessage);
    expect(el.querySelector('[data-testid="funding-scanning-reason"]')).toBeNull();
    const button = el.querySelector('[data-testid="inscribe-btn"]') as HTMLButtonElement | null;
    expect(button?.disabled).toBe(true);
    button?.click();
    expect(mintSpy).not.toHaveBeenCalled();
  });

  // A pick set aside for want of a scan answer (DroppedSelection.reason) is
  // worded by the SDK's droppedPickLine, never by a sentence of the page's own.
  it.each([
    ['not-scanned', 'What the coin you picked holds has not been checked yet, so it was replaced.'],
    ['scan-failed', 'The coin you picked could not be checked just now, so your pick was set aside. Pick it again in a moment.'],
  ] as const)('a pick dropped as %s shows the SDK sentence', async (reason, sentence) => {
    walletSubject.next(wallet());
    await (component as any).handleFile(pngFile());
    await settle();
    emit({ droppedSelection: { txid: 'a'.repeat(64), vout: 0, reason } });
    fixture.detectChanges();
    const line = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="funding-dropped-selection"]');
    expect(line?.getAttribute('data-reason')).toBe(reason);
    expect((line?.textContent ?? '').replace(/\s+/g, ' ')).toContain(sentence);
    expect(line?.textContent ?? '').not.toContain('can no longer be spent as picked');
  });

  it('a too-heavy reveal shows the SDK sentence above the button, before any click', async () => {
    walletSubject.next(wallet());
    await (component as any).handleFile(pngFile());
    await settle();
    const message = 'This inscription is too large for Bitcoin nodes to pass on (over 400,000 weight units). Use a smaller file, or compress it.';
    emit({ revealWeight: revealWeightVerdict(400_001), userMessage: message });
    fixture.detectChanges();
    const line = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="inscribe-weight-message"]');
    expect((line?.textContent ?? '').trim()).toBe(message);

    emit({ revealWeight: revealWeightVerdict(399_999), userMessage: null });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="inscribe-weight-message"]')).toBeNull();
  });

  it('compression lowers the shown size to what the SDK prices for the compressed body', async () => {
    utxos = [coin('a', 100_000)];
    walletSubject.next(wallet());
    fixture.detectChanges();
    await settle();
    component.setFeeRate(2);
    gzipAssessmentOnce();
    await (component as any).handleFile(textFile());
    const n = (v: number): string => formatSats(v).replace(/\u00A0/g, ' ');
    const shown = (): string => ((fixture.nativeElement as HTMLElement).querySelector('[data-testid="inscribe-total-cost"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();

    component.toggleCompression(false);
    await settle();
    await priced();
    const plain = component.costView();
    expect(plain).not.toBeNull();
    expect(shown()).toBe(`You pay ${n(plain!.totalSats)} sats ${n(plain!.vsize)} vB`);

    component.toggleCompression(true);
    await settle();
    await priced();
    const compressed = component.costView();
    expect(compressed!.vsize).toBeLessThan(plain!.vsize);
    expect(compressed!.totalSats).toBeLessThan(plain!.totalSats);
    expect(shown()).toBe(`You pay ${n(compressed!.totalSats)} sats ${n(compressed!.vsize)} vB`);
  });

  it('not-worthIt (already compressed) → toggle off, raw body, no content_encoding', async () => {
    await (component as any).handleFile(pngFile());   // image/png is already compressed: worthIt false
    expect(component.compressEnabled).toBe(false);
    expect(component.activeContentEncoding).toBeUndefined();
    const last = lastContent();
    expect(last.contentEncoding).toBeUndefined();
    expect(last.source.body).toBe(component.pickedFile?.bytes);
  });

  it('toggleCompression(false) after a worthIt pick → falls back to the raw body', async () => {
    gzipAssessmentOnce();
    await (component as any).handleFile(textFile());
    expect(component.isCompressed).toBe(true);
    setContentSpy.mockClear();
    component.toggleCompression(false);
    const last = lastContent();
    expect(component.isCompressed).toBe(false);
    expect(last.contentEncoding).toBeUndefined();
    expect(last.source.body).toBe(component.pickedFile?.bytes);
  });

  // ---- Note ---------------------------------------------------------------

  it('note defaults to "ordpool.space" and is threaded into content', async () => {
    await (component as any).handleFile(pngFile());
    const last = setContentSpy.mock.calls[setContentSpy.mock.calls.length - 1][0];
    expect(last.note).toBe('ordpool.space');
  });

  it('empty note → the tag is omitted (undefined)', async () => {
    await (component as any).handleFile(pngFile());
    setContentSpy.mockClear();
    component.noteControl.setValue('   ');
    const last = setContentSpy.mock.calls[setContentSpy.mock.calls.length - 1][0];
    expect(last.note).toBeUndefined();
  });

  // ---- Metadata -----------------------------------------------------------

  function lastContent(): any {
    return setContentSpy.mock.calls[setContentSpy.mock.calls.length - 1]?.[0];
  }
  /** The bytes the real deterministic-CBOR encoder writes for `value`. */
  const cbor = (value: unknown): Uint8Array => encodeCborDeterministic(value);

  it('KV metadata → encoded bytes threaded into content', async () => {
    await (component as any).handleFile(pngFile());
    component.addMetadataRow();
    component.setMetadataRow(0, 'collection', 'cats');
    expect(component.metadataBytes).not.toBeNull();
    expect(lastContent().metadata).toEqual(cbor({ collection: 'cats' }));
  });

  it('empty metadata → no metadata tag', async () => {
    await (component as any).handleFile(pngFile());
    expect(lastContent().metadata).toBeUndefined();
  });

  it('blank keys are dropped from KV metadata', async () => {
    await (component as any).handleFile(pngFile());
    component.addMetadataRow();
    component.setMetadataRow(0, '   ', 'ignored');
    expect(component.metadataBytes).toBeNull();
    expect(lastContent().metadata).toBeUndefined();
  });

  it('invalid JSON → metadataInvalid, no bytes, mint blocked', async () => {
    await (component as any).handleFile(pngFile());
    component.switchMetadataMode('json');
    component.onMetadataJsonChange('{ not valid');
    expect(component.metadataInvalid).toBe(true);
    expect(component.metadataError).toContain('Invalid JSON');
    expect(component.metadataBytes).toBeNull();
  });

  it('valid nested JSON → bytes encode the nested object', async () => {
    await (component as any).handleFile(pngFile());
    component.switchMetadataMode('json');
    component.onMetadataJsonChange('{"a":{"b":1},"list":[1,2]}');
    expect(component.metadataInvalid).toBe(false);
    const bytes = component.metadataBytes;
    expect(bytes).not.toBeNull();
    expect(bytes).toEqual(cbor({ a: { b: 1 }, list: [1, 2] }));
  });

  it('KV → JSON mode serialises the current object', async () => {
    await (component as any).handleFile(pngFile());
    component.addMetadataRow();
    component.setMetadataRow(0, 'edition', '21');
    component.switchMetadataMode('json');
    expect(component.metadataMode).toBe('json');
    expect(JSON.parse(component.metadataJson)).toEqual({ edition: '21' });
  });

  it('JSON → KV parses back a flat object', async () => {
    await (component as any).handleFile(pngFile());
    component.switchMetadataMode('json');
    component.onMetadataJsonChange('{"a":"1","b":"2"}');
    component.switchMetadataMode('kv');
    expect(component.metadataMode).toBe('kv');
    expect(component.metadataRows).toEqual([{ key: 'a', value: '1' }, { key: 'b', value: '2' }]);
  });

  it('JSON → KV refused for nested data (JSON stays authoritative)', async () => {
    await (component as any).handleFile(pngFile());
    component.switchMetadataMode('json');
    component.onMetadataJsonChange('{"a":{"b":1}}');
    component.switchMetadataMode('kv');
    expect(component.metadataMode).toBe('json');
    expect(component.metadataModeHint).toContain('nested');
  });

  it('inscribeAnother resets metadata state', () => {
    component.metadataRows = [{ key: 'a', value: 'b' }];
    component.metadataBytes = new Uint8Array([1]);
    component.metadataMode = 'json';
    component.inscribeAnother();
    expect(component.metadataRows).toEqual([]);
    expect(component.metadataBytes).toBeNull();
    expect(component.metadataMode).toBe('kv');
  });

  // ---- Delegate mode ------------------------------------------------------

  const DELEGATE_ID = 'a'.repeat(64) + 'i0';

  it('switch to delegate mode clears the picked file', async () => {
    await (component as any).handleFile(pngFile());
    expect(component.pickedFile).not.toBeNull();
    component.switchInscribeMode('delegate');
    expect(component.inscribeMode).toBe('delegate');
    expect(component.pickedFile).toBeNull();
  });

  it('valid delegate id → empty body + delegate in content, no contentType', () => {
    component.switchInscribeMode('delegate');
    component.onDelegateIdChange(DELEGATE_ID);
    expect(component.delegateIdError).toBe('');
    expect(component.hasContent).toBe(true);
    const c = lastContent();
    expect(c.source.kind).toBe('delegate');
    expect(c.source.delegate).toBe(DELEGATE_ID);
    expect(c.source.body).toBeUndefined();
    expect(c.source.contentType).toBeUndefined();
  });

  it('invalid delegate id → error, blocked, no content', () => {
    component.switchInscribeMode('delegate');
    component.onDelegateIdChange('not-an-id');
    expect(component.delegateIdError).toContain('valid inscription id');
    expect(component.delegateInvalid).toBe(true);
    expect(lastContent()).toBeNull();
  });

  it('delegate content still carries note + metadata', () => {
    component.switchInscribeMode('delegate');
    component.addMetadataRow();
    component.setMetadataRow(0, 'k', 'v');
    component.onDelegateIdChange(DELEGATE_ID);
    const c = lastContent();
    expect(c.source.delegate).toBe(DELEGATE_ID);
    expect(c.note).toBe('ordpool.space');
    expect(c.metadata).toEqual(cbor({ k: 'v' }));
  });

  it('inscribe() in delegate mode → gate intent has empty body + no contentType, mint runs', async () => {
    component.switchInscribeMode('delegate');
    component.onDelegateIdChange(DELEGATE_ID);
    await priced();
    component.inscribe(wallet());
    const intent = validateSpy.mock.calls[validateSpy.mock.calls.length - 1][0].operation.intent;
    expect(intent.body.length).toBe(0);
    expect(intent.contentType).toBeUndefined();
    expect(mintSpy).toHaveBeenCalled();
  });

  it('leaving delegate mode clears the delegate id', () => {
    component.switchInscribeMode('delegate');
    component.onDelegateIdChange(DELEGATE_ID);
    component.switchInscribeMode('file');
    expect(component.inscribeMode).toBe('file');
    expect(component.delegateId).toBe('');
    expect(component.delegateInvalid).toBe(false);
  });

  // ---- Total-size cap + cost accuracy (review fixes) ----------------------

  it('oversize total (small file + huge metadata) is blocked before minting', async () => {
    await (component as any).handleFile(pngFile());
    // 400 KB of metadata pushes body+metadata+note past the 350 KB cap even
    // though the file itself is tiny (the SDK gate only sees the 8-byte file).
    component.metadataBytes = new Uint8Array(400_000);
    await priced();
    component.inscribe(wallet());
    expect(component.mintGateError).toMatch(/cap|350/);
    expect(mintSpy).not.toHaveBeenCalled();
  });

  // The fee input is text (not type=number) so its DISPLAY is always dots,
  // matching the presets, regardless of the browser locale. onFeeRateInput
  // coerces the raw string back to the numeric control.
  describe('fee-rate decimal entry (locale-agnostic)', () => {
    it('a dot decimal sets the numeric control value', () => {
      component.onFeeRateInput('0.2');
      expect(component.cfeeRate.value).toBe(0.2);
      expect(component.feeRateDisplay).toBe('0.2');
    });

    it('a comma decimal (non-English browser) yields the same number, raw string preserved', () => {
      component.onFeeRateInput('0,2');
      expect(component.cfeeRate.value).toBe(0.2);
      expect(component.feeRateDisplay).toBe('0,2');
    });

    it('empty and non-numeric input clear to null and flag required (never NaN)', () => {
      component.onFeeRateInput('');
      expect(component.cfeeRate.value).toBeNull();
      expect(component.cfeeRate.hasError('required')).toBe(true);
      component.onFeeRateInput('abc');
      expect(component.cfeeRate.value).toBeNull();
      expect(component.cfeeRate.hasError('required')).toBe(true);
    });

    it('below-floor and above-ceiling still validate after text entry', () => {
      component.onFeeRateInput('0,05');
      expect(component.cfeeRate.hasError('min')).toBe(true);
      component.onFeeRateInput('2000');
      expect(component.cfeeRate.hasError('max')).toBe(true);
    });

    // Seam with the SDK gate and orchestrator: a fractional rate the node
    // relays (Core v30.2 floor 0.1 sat/vB) reaches signing, one below the
    // floor stops at the gate with its reason. Both run the real SDK code.
    it('a fractional rate (1.5 sat/vB) passes the real gate and reaches signing', async () => {
      await (component as any).handleFile(pngFile());
      component.onFeeRateInput('1.5');
      expect(component.cfeeRate.valid).toBe(true);
      await priced();
      component.inscribe(wallet());
      expect(component.mintGateError).toBe('');
      expect(mintSpy).toHaveBeenCalled();
      expect(orchestrator.getSnapshot().feeRate).toBe(1.5);
    });

    it('a rate below the relay floor (0.05 sat/vB) stops at the real gate, mint NOT called', async () => {
      await (component as any).handleFile(pngFile());
      component.onFeeRateInput('0.05');
      await priced();
      component.inscribe(wallet());
      expect(mintSpy).not.toHaveBeenCalled();
      expect(component.mintGateError).toContain('fee-rate-below-min-relay');
    });

    it('clicking a fee preset syncs the display to a dot string', () => {
      component.setFeeRate(1.71);
      expect(component.cfeeRate.value).toBe(1.71);
      expect(component.feeRateDisplay).toBe('1.71');
    });
  });

  // Every verdict here comes out of the real orchestrator and the real funding
  // policy (`recommendFunding`), fed through its two IO ports: the coins electrs
  // lists and what the content scan says about each.
  describe('funding-status gating (inscribe-button enable)', () => {
    const DELEGATE = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
    const INSCRIPTION_ON_COIN = 'e'.repeat(64) + 'i0';
    const carriesInscription: UtxoClassification = {
      verdict: 'has-assets',
      assets: { inscriptionIds: [INSCRIPTION_ON_COIN], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false },
    };
    const outpoint = (u: TxnOutput) => `${u.txid}:${u.vout}`;

    /** Connect `w` holding `coins`, give it something to inscribe, let the SDK decide. */
    async function fund(w: WalletInfo, coins: TxnOutput[], dirty: TxnOutput[] = []): Promise<void> {
      utxos = coins;
      dirty.forEach((u) => verdicts.set(outpoint(u), carriesInscription));
      walletSubject.next(w);
      fixture.detectChanges();
      await settle();
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange(DELEGATE);
      component.setFeeRate(2);
      await settle();
    }

    it('a clean covering coin resolves to ready: CTA enabled, no notice', async () => {
      await fund(wallet(), [coin('a', 100_000)]);
      expect(component.fundingStatus()).toBe('auto');
      expect(component.fundingCta().kind).toBe('ready');
      expect(component.hasFundingSource()).toBe(true);
      expect(component.noticeView(null)).toBeNull();
    });

    it('only a dirty coin covers, separate payment address: CTA enabled WITH a notice naming the inscription', async () => {
      const dirty = coin('b', 100_000);
      await fund(wallet(), [dirty], [dirty]);
      expect(component.fundingCta().kind).toBe('notice');
      expect(component.hasFundingSource()).toBe(true);
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual([INSCRIPTION_ON_COIN]);
    });

    it('only a dirty coin covers, one address for everything: CTA disabled with the warning', async () => {
      const dirty = coin('c', 100_000);
      await fund(singleAddressWallet(), [dirty], [dirty]);
      expect(component.fundingStatus()).toBe('expert-required');
      expect(component.fundingCta().kind).toBe('warning');
      expect(component.hasFundingSource()).toBe(false);
    });

    it('no coin covers: insufficient, CTA disabled', async () => {
      await fund(wallet(), [coin('d', 1_000)]);
      expect(component.fundingStatus()).toBe('insufficient');
      expect(component.fundingCta().kind).toBe('insufficient');
      expect(component.hasFundingSource()).toBe(false);
    });

    it('a scan that has not answered holds the CTA in scanning', async () => {
      const pending = coin('f', 100_000);
      // A content scan that never answers: the verdict is unknown, so not clean.
      const scanner = TestBed.inject(UtxoContentScanner) as unknown as { classify: (outpoint: string) => Promise<UtxoClassification> };
      scanner.classify = () => new Promise<UtxoClassification>(() => undefined);
      await fund(wallet(), [pending]);
      expect(component.fundingCta().kind).toBe('scanning');
      expect(component.hasFundingSource()).toBe(false);
      // No resolved verdict at all means nothing resolves (a refused input or
      // a failed recompute, ordpool-sdk 5857c66): blocked, the CTA still off.
      emit({ resolvedFundingStatus: null });
      expect(component.fundingCta().kind).toBe('blocked');
      expect(component.hasFundingSource()).toBe(false);
    });

    // The disabled button states its reason while the content scan runs (audit
    // F4; money path: nothing covers or still scanning -> disabled, with why).
    it('a scan that has not answered names its reason beside the disabled button', async () => {
      const pending = coin('f', 100_000);
      const scanner = TestBed.inject(UtxoContentScanner) as unknown as { classify: (outpoint: string) => Promise<UtxoClassification> };
      scanner.classify = () => new Promise<UtxoClassification>(() => undefined);
      await fund(wallet(), [pending]);
      fixture.detectChanges();
      expect(component.fundingCta().kind).toBe('scanning');
      const reason = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="funding-scanning-reason"]');
      expect((reason?.textContent ?? '').replace(/\s+/g, ' ').trim())
        .toBe('Checking your coins…');
    });

    it('a settled verdict shows no scanning reason', async () => {
      await fund(wallet(), [coin('a', 100_000)]);
      fixture.detectChanges();
      expect(component.fundingCta().kind).toBe('ready');
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="funding-scanning-reason"]')).toBeNull();
    });

    it('the CTA follows the RESOLVED coin, not the recommendation: a hand-picked dirty coin on a one-address wallet is enabled WITH the assets named', async () => {
      const dirty = coin('a', 100_000);
      await fund(singleAddressWallet(), [dirty], [dirty]);
      expect(component.fundingStatus()).toBe('expert-required');
      expect(component.hasFundingSource()).toBe(false);
      // The user picks the dirty coin by hand in the picker; the SDK re-decides
      // for that coin.
      const sim = orchestrator.getSnapshot().simulations.find((r) => outpoint(r.utxo) === outpoint(dirty));
      expect(sim?.simulation).toBeTruthy();
      component.selectPaymentOutput({ paymentOutput: dirty, simulation: sim?.simulation ?? null, available: true, scan: { kind: 'scanned-with-assets', content: {} } as never, bucket: 'assets' });
      await settle();
      expect(orchestrator.getSnapshot().resolvedFundingStatus).toBe('asset-notice');
      expect(component.hasFundingSource()).toBe(true);
      expect(component.fundingCta().kind).toBe('notice');
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual([INSCRIPTION_ON_COIN]);
    });

    // Seam for the SDK's resolved-coin assets (audit B1): after an explicit
    // pick, the coin that will be spent differs from the recommendation. The
    // notice must name what is on the SPENT coin; naming the recommended coin's
    // inscription would inform the reader about a coin that is not spent.
    it('after an explicit pick the notice names the inscription on the coin that will be spent, not the recommended coin', async () => {
      const onRecommended = 'a'.repeat(64) + 'i0';
      const onPicked = 'b'.repeat(64) + 'i0';
      const small = coin('a', 60_000);
      const large = coin('b', 100_000);
      verdicts.set(outpoint(small), { verdict: 'has-assets', assets: { inscriptionIds: [onRecommended], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } });
      verdicts.set(outpoint(large), { verdict: 'has-assets', assets: { inscriptionIds: [onPicked], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } });
      await fund(wallet(), [small, large]);

      const recommended = orchestrator.getSnapshot().fundingRecommendation.recommended;
      expect(recommended ? outpoint(recommended) : null).toBe(outpoint(small));
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual([onRecommended]);

      const sim = orchestrator.getSnapshot().simulations.find((r) => outpoint(r.utxo) === outpoint(large));
      expect(sim?.simulation).toBeTruthy();
      component.selectPaymentOutput({ paymentOutput: large, simulation: sim?.simulation ?? null, available: true, scan: { kind: 'scanned-with-assets', content: {} } as never, bucket: 'assets' });
      await settle();

      const spent = orchestrator.getSnapshot().resolvedFundingUtxo;
      expect(spent ? outpoint(spent) : null).toBe(outpoint(large));
      expect(component.fundingCta().kind).toBe('notice');
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual([onPicked]);
    });
  });

  // wallet-ux-round3 §12: the single-address INFO note beside the Inscribe
  // button, against the REAL template this spec renders (NO_ERRORS_SCHEMA).
  // Shown whenever a single-address wallet is connected; absent otherwise. No
  // acknowledgement, no amber — info, not a warning.
  describe('single-address note (wallet-ux-round3 §12)', () => {
    const q = (sel: string): Element | null => (fixture.nativeElement as HTMLElement).querySelector(sel);

    it('renders the note, naming the wallet, when a single-address wallet is connected', () => {
      // A real single-address wallet type (UniSat) so the caveat names it; Xverse
      // is genuinely dual-address. usesSingleAddress keys on the two equal addresses.
      walletSubject.next(wallet({ type: 'unisat' as WalletInfo['type'], ordinalsAddress: 'bc1p-same', paymentAddress: 'bc1p-same' }));
      fixture.detectChanges();
      const note = q('[data-testid="single-address-note"]');
      expect(note).toBeTruthy();
      // Mutation-worthy on the wallet name: if the component dropped the label the
      // note would open "This wallet keeps..." and not contain the UniSat sentence.
      // One muted line, the caveat's first sentence; the rest behind "Why?";
      // the two together are the SDK text unchanged.
      const first = (note!.querySelector('[data-testid="caveat-first"]')?.textContent ?? '').trim();
      const rest = (note!.querySelector('details [data-testid="caveat-rest"]')?.textContent ?? '').trim();
      expect(first).toBe('Your UniSat wallet keeps your coins and your cats at one address.');
      expect(`${first} ${rest}`).toBe(singleAddressCaveat('cats', 'UniSat'));
    });

    it('does NOT render the note for a dual-address wallet', () => {
      walletSubject.next(wallet()); // default helper: distinct ordinals/payment addresses
      fixture.detectChanges();
      expect(q('[data-testid="single-address-note"]')).toBeNull();
    });
  });

  describe('Title + Traits (tag-17 properties)', () => {
    // Delegate mode with a valid id lets syncContent produce content without a
    // file, so setContentSpy carries whatever title/traits the editor built.
    const VALID_DELEGATE = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
    function enterDelegate(): void {
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange(VALID_DELEGATE);
    }
    const lastContent = () => {
      const calls = setContentSpy.mock.calls;
      return calls.length ? calls[calls.length - 1][0] : undefined;
    };

    it('sends the title on the content, and omits it when empty', () => {
      enterDelegate();
      component.titleControl.setValue('My inscription');
      expect(lastContent()?.title).toBe('My inscription');
      component.titleControl.setValue('');
      expect(lastContent()?.title).toBeUndefined();
    });

    it('sends traits as ordered [name, value] pairs in row order, dropping empty-named rows', () => {
      enterDelegate();
      component.addTraitRow();
      component.addTraitRow();
      component.addTraitRow();
      component.onTraitNameChange(0, 'zeta');  component.onTraitValueChange(0, '1');
      component.onTraitNameChange(1, '   ');   component.onTraitValueChange(1, 'dropped'); // empty name
      component.onTraitNameChange(2, 'alpha'); component.onTraitValueChange(2, '2');
      // row order preserved (zeta before alpha), empty-named row dropped
      expect(lastContent()?.traits).toEqual([['zeta', '1'], ['alpha', '2']]);
    });

    it('omits traits entirely when no named rows remain', () => {
      enterDelegate();
      component.addTraitRow();
      component.onTraitValueChange(0, 'value with no name');
      expect(lastContent()?.traits).toBeUndefined();
    });

    it('flags the first duplicate trait name (ord drops all properties on a dup)', () => {
      component.addTraitRow();
      component.addTraitRow();
      component.addTraitRow();
      component.onTraitNameChange(0, 'Color');
      component.onTraitNameChange(1, 'Rank');
      component.onTraitNameChange(2, 'Color');
      expect(component.traitDuplicateName).toBe('Color');
      // rename the duplicate away -> no warning
      component.onTraitNameChange(2, 'Shade');
      expect(component.traitDuplicateName).toBe('');
    });

    it('removeTraitRow drops the row', () => {
      component.addTraitRow();
      component.onTraitNameChange(0, 'keep');
      expect(component.traitRows.length).toBe(1);
      component.removeTraitRow(0);
      expect(component.traitRows.length).toBe(0);
    });
  });

  describe('Gallery (ord --gallery, tag-17 properties)', () => {
    // Two well-formed inscription ids for the gallery rows.
    const ID_A = 'a'.repeat(64) + 'i0';
    const ID_B = 'b'.repeat(64) + 'i1';

    // Delegate mode so setContentSpy carries whatever gallery the editor built,
    // with no dependence on a picked file.
    function enterDelegate(): void {
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange('6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0');
    }
    const lastContent = () => {
      const calls = setContentSpy.mock.calls;
      return calls.length ? calls[calls.length - 1][0] : undefined;
    };
    // Run the debounced existence check now (bypass the 400ms), then flush.
    const runCheck = async () => {
      await (component as any).checkGalleryExistence();
    };

    it('sends gallery ids as an ordered array in row order, dropping empty rows', () => {
      enterDelegate();
      component.addGalleryRow();
      component.addGalleryRow();
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      component.onGalleryIdChange(1, '   ');   // empty -> dropped
      component.onGalleryIdChange(2, ID_B);
      expect(lastContent()?.gallery).toEqual([ID_A, ID_B]);
    });

    it('omits gallery entirely when no non-empty rows remain', () => {
      enterDelegate();
      component.addGalleryRow();
      component.onGalleryIdChange(0, '   ');
      expect(lastContent()?.gallery).toBeUndefined();
    });

    it('marks a well-formed id that exists as "exists"', async () => {
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      await runCheck();
      expect(component.galleryItemStatus(ID_A)).toBe('exists');
    });

    it('marks a well-formed id the server does not have as "missing"', async () => {
      checkInscriptionsExistImpl = async (ids) => new Map(ids.map((id) => [id, 'missing' as Existence]));
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      await runCheck();
      expect(component.galleryItemStatus(ID_A)).toBe('missing');
    });

    it('marks a malformed id as "invalid" without any lookup', async () => {
      const seen: string[] = [];
      checkInscriptionsExistImpl = async (ids) => { seen.push(...ids); return new Map(ids.map((id) => [id, 'exists' as Existence])); };
      component.addGalleryRow();
      component.onGalleryIdChange(0, 'not-an-id');
      await runCheck();
      expect(component.galleryItemStatus('not-an-id')).toBe('invalid');
      expect(seen).toEqual([]); // never sent to the server
    });

    it('shows a failed lookup ("unknown") as "checking", never "missing"', async () => {
      checkInscriptionsExistImpl = async (ids) => new Map(ids.map((id) => [id, 'unknown' as Existence]));
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      await runCheck();
      expect(component.galleryItemStatus(ID_A)).toBe('checking');
    });

    it('galleryInvalid is true for a missing/invalid row and false when all exist', async () => {
      // one missing id blocks
      checkInscriptionsExistImpl = async (ids) => new Map(ids.map((id) => [id, 'missing' as Existence]));
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      await runCheck();
      expect(component.galleryInvalid).toBe(true);
      // resolve it to exists -> no longer blocks
      (component as any).galleryExistence.set(ID_A, 'exists');
      expect(component.galleryInvalid).toBe(false);
    });

    it('removeGalleryRow drops the row', () => {
      component.addGalleryRow();
      component.onGalleryIdChange(0, ID_A);
      expect(component.galleryRows.length).toBe(1);
      component.removeGalleryRow(0);
      expect(component.galleryRows.length).toBe(0);
    });
  });

  describe('Metaprotocol / postage / commit-fee-rate (tag-7 + output economics)', () => {
    function enterDelegate(): void {
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange('6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0');
    }
    const lastContent = () => {
      const calls = setContentSpy.mock.calls;
      return calls.length ? calls[calls.length - 1][0] : undefined;
    };

    it('sends metaprotocol on the content, and omits it when empty', () => {
      enterDelegate();
      component.metaprotocolControl.setValue('brc-20');
      expect(lastContent()?.metaprotocol).toBe('brc-20');
      component.metaprotocolControl.setValue('');
      expect(lastContent()?.metaprotocol).toBeUndefined();
    });

    it('omits postageSats at the 546 default, sends it when changed', () => {
      enterDelegate();
      // default 546 -> omitted (SDK defaults to it)
      expect(lastContent()?.postageSats).toBeUndefined();
      component.postageControl.setValue(10_000);
      expect(lastContent()?.postageSats).toBe(10_000);
    });

    it('omits commitFeeRatePerVbyte when empty, sends it when set', () => {
      enterDelegate();
      expect(lastContent()?.commitFeeRatePerVbyte).toBeUndefined();
      component.commitFeeRateControl.setValue(5);
      expect(lastContent()?.commitFeeRatePerVbyte).toBe(5);
    });

    describe('typing a postage', () => {
      const WHOLE = 'Enter whole sats without a comma or a point, for example 21 000.';
      const RANGE = 'Postage must be between 546 and 1 000 000 sats.';
      const field = (): HTMLInputElement => fixture.nativeElement.querySelector('[data-testid="inscribe-postage-input"]');
      const error = (): string | null => fixture.nativeElement.querySelector('[data-testid="inscribe-postage-error"]')?.textContent.replace(/\s+/g, ' ').trim() ?? null;
      const type = (text: string): void => {
        enterDelegate();
        redraw();
        field().value = text;
        field().dispatchEvent(new Event('input'));
        redraw();
      };

      it.each([
        ['546', 546], ['21000', 21_000], ['21 000', 21_000], ['21\u00a0000', 21_000], [' 1000000 ', 1_000_000],
      ])('%p is taken as %p sats', (text, sats) => {
        type(text);
        expect(error()).toBeNull();
        expect(component.form.valid).toBe(true);
        expect(lastContent()?.postageSats ?? 546).toBe(sats);
      });

      it.each([
        ['546.5', WHOLE], ['546,5', WHOLE], ['600.000', WHOLE], ['1e3', WHOLE], ['1e', WHOLE], ['-600', WHOLE], ['', WHOLE], ['   ', WHOLE],
        ['545', RANGE], ['0', RANGE], ['1000001', RANGE],
      ])('%p blocks the mint and says why', (text, sentence) => {
        type(text);
        expect(error()).toBe(sentence);
        expect(component.form.invalid).toBe(true);
        expect(field().value).toBe(text);
      });

      it('resetting the options puts the standard postage back into the field', () => {
        type('1e3');
        (component as unknown as { resetAdvancedOptions(): void }).resetAdvancedOptions();
        redraw();
        expect(component.postageControl.value).toBe(546);
        expect(field().value).toBe('546');
      });
    });

    it('a below-minimum postage makes the form invalid (blocks the mint)', () => {
      component.postageControl.setValue(100);
      expect(component.postageControl.invalid).toBe(true);
      expect(component.form.invalid).toBe(true);
      component.postageControl.setValue(546);
      expect(component.postageControl.invalid).toBe(false);
    });

    it.each([
      [546, '$0.27'], [21_000, '$10.50'],
      [null, null], [NaN, null], [0, null], [-5, null], [545, null], [546.5, null], [1_000_001, null],
    ])('a postage of %p shows %p under the field with a rate, and nothing without one', (sats, shown) => {
      enterDelegate();
      const under = (): string | undefined => fixture.nativeElement.querySelector('[data-testid="inscribe-postage-fiat"]')?.textContent.trim();
      component.postageControl.setValue(sats as number);
      redraw();
      expect(fixture.nativeElement.querySelector('[data-testid="inscribe-postage-input"]')).not.toBeNull();
      expect(under()).toBeUndefined();
      conversions$.next(liveRate());
      redraw();
      expect(under() ?? null).toBe(shown);
    });

    it('a below-floor commit fee rate makes the form invalid (blocks the mint)', () => {
      component.commitFeeRateControl.setValue(0.05);
      expect(component.commitFeeRateControl.invalid).toBe(true);
      expect(component.form.invalid).toBe(true);
      component.commitFeeRateControl.setValue(null); // empty is valid (defaults to reveal rate)
      expect(component.commitFeeRateControl.invalid).toBe(false);
    });
  });

  describe('Rare-sat picker (ord --sat targeting)', () => {
    const coin = (txid: string, vout = 0) => ({ txid, vout, value: 10_000, status: { confirmed: true } });
    const row = (over: Partial<PickerRow>): PickerRow => ({
      utxo: coin('a'.repeat(64)), address: ORDINALS_ADDRESS, rareSat: null, status: 'scanned', contentLines: [], refusal: null, ...over,
    });

    it('scan splits rows into rare candidates, common, and unknown', async () => {
      findRareSatsInOutputsImpl = async () => [
        row({ utxo: coin('a'.repeat(64)), rareSat: { sat: 5_000_000_000, offset: 0, rarity: 'uncommon' } }),
        row({ utxo: coin('b'.repeat(64)), rareSat: null, status: 'scanned' }),       // common
        row({ utxo: coin('c'.repeat(64)), rareSat: null, status: 'unknown', address: null }), // couldn't check
      ];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      expect(component.rareSatCandidates.length).toBe(1);
      expect(component.rareSatCandidates[0].rareSat?.rarity).toBe('uncommon');
      expect(component.rareSatUnknownCount).toBe(1);
      expect(component.rareSatScannedEmpty).toBe(false);
    });

    it('a coin that is scanned-but-common is not a candidate and reads as empty', async () => {
      findRareSatsInOutputsImpl = async () => [row({ rareSat: null, status: 'scanned' })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      expect(component.rareSatCandidates.length).toBe(0);
      expect(component.rareSatUnknownCount).toBe(0);
      expect(component.rareSatScannedEmpty).toBe(true);
    });

    it('an unknown row is counted separately, never as a rare-sat candidate', async () => {
      findRareSatsInOutputsImpl = async () => [row({ status: 'unknown', address: null, rareSat: null })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      expect(component.rareSatCandidates.length).toBe(0);
      expect(component.rareSatUnknownCount).toBe(1);
    });

    it.each([
      [1, 'Couldn’t check 1 coin. It may still be waiting for a block, or ord did not answer. It isn’t ruled out; scan again later.'],
      [2, 'Couldn’t check 2 coins. They may still be waiting for a block, or ord did not answer. They aren’t ruled out; scan again later.'],
    ])('%i unchecked beside a common coin: the page says so and never that there is no rare sat', async (count, sentence) => {
      walletSubject.next(wallet());
      fixture.detectChanges();
      findRareSatsInOutputsImpl = async () => [
        row({ rareSat: null, status: 'scanned' }),
        ...Array.from({ length: count }, () => row({ status: 'unknown', address: null, rareSat: null })),
      ];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      fixture.detectChanges();
      const note = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`)?.textContent?.trim();
      expect(note('inscribe-raresat-unknown')).toBe(sentence);
      expect(note('inscribe-raresat-empty')).toBeUndefined();
    });

    // ordpool-sdk 5857c66: a row names everything on its coin (contentLines)
    // and, when the SDK refuses the sat (the coin carries more than that
    // sat), its refusal: the sentence replaces "Inscribe here", no button.
    it('a refused row shows what the coin carries and the SDK refusal, and no Inscribe here button', async () => {
      walletSubject.next(wallet());
      fixture.detectChanges();
      const refusal = { code: 'action-input-carries-assets', userMessage: 'This sat sits on a coin that also carries other assets, so it cannot be inscribed onto here.' };
      findRareSatsInOutputsImpl = async () => [row({
        rareSat: { sat: 1, offset: 0, rarity: 'rare' },
        contentLines: [{ text: 'Inscription 11111111…111111i0', title: '1'.repeat(64) + 'i0', href: null }, { text: 'Rare sat from block 0', title: null, href: null }],
        refusal,
      })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      const rowEl = el.querySelector('[data-testid="inscribe-raresat-row-0"]');
      expect(rowEl).not.toBeNull();
      expect(rowEl?.querySelector('[data-testid="inscribe-raresat-pick-0"]')).toBeNull();
      expect((rowEl?.querySelector('[data-testid="inscribe-raresat-refusal-0"]')?.textContent ?? '').trim()).toBe(refusal.userMessage);
      expect((rowEl?.querySelector('[data-testid="inscribe-raresat-content-0"]')?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('Inscription 11111111…111111i0 Rare sat from block 0');
    });

    it('the scan reads each whole coin through the funding content scan, so the SDK can name and refuse', async () => {
      await component.scanForRareSats(ORDINALS_ADDRESS);
      expect((lastRareSatOptions as { scan?: unknown }).scan).toBe(TestBed.inject(fundingContentScan));
    });

    it('an allowed row keeps its Inscribe here button and shows no refusal', async () => {
      walletSubject.next(wallet());
      fixture.detectChanges();
      findRareSatsInOutputsImpl = async () => [row({ rareSat: { sat: 1, offset: 0, rarity: 'rare' }, contentLines: [{ text: 'Rare sat from block 0', title: null, href: null }] })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect((el.querySelector('[data-testid="inscribe-raresat-pick-0"]')?.textContent ?? '').trim()).toBe('Inscribe here');
      expect(el.querySelector('[data-testid="inscribe-raresat-refusal-0"]')).toBeNull();
    });

    it('pickRareSat selects, re-pick and clearRareSat both clear', async () => {
      findRareSatsInOutputsImpl = async () => [row({ rareSat: { sat: 1, offset: 0, rarity: 'rare' } })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      const r = component.rareSatCandidates[0];
      component.pickRareSat(r);
      expect(component.selectedRareSat).toBe(r);
      component.pickRareSat(r);                 // re-pick toggles off
      expect(component.selectedRareSat).toBeNull();
      component.pickRareSat(r);
      component.clearRareSat();
      expect(component.selectedRareSat).toBeNull();
    });

    it('a below-floor sat is no longer blocked: the orchestrator sources padding, satTarget still builds', async () => {
      walletSubject.next(wallet());
      fixture.detectChanges();
      findRareSatsInOutputsImpl = async () => [row({ address: ORDINALS_ADDRESS, rareSat: { sat: 1, offset: 100, rarity: 'epic' } })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      component.pickRareSat(component.rareSatCandidates[0]);
      expect(component.rareSatBlocked).toBe(false);              // padding is not a block anymore
      expect((component as any).satTarget?.kind).toBe('in-utxo'); // target still built
    });

    it('rareSatPadding surfaces the padding coin the orchestrator sourced (snapshot.padding)', () => {
      expect(component.rareSatPadding()).toBeNull(); // none by default
      emit({ padding: { utxo: { txid: 'p'.repeat(64), vout: 2, value: 546, status: { confirmed: true } } as TxnOutput, shortfallSats: 230, automatic: true } });
      const pad = component.rareSatPadding();
      expect(pad?.automatic).toBe(true);
      expect(pad?.utxo.vout).toBe(2);
      expect(pad?.shortfallSats).toBe(230);
    });

    it('the padding coin shows its value with the fiat half, and in sats without a rate', () => {
      walletSubject.next(wallet());
      emit({ padding: { utxo: { txid: 'd'.repeat(64), vout: 2, value: 21_000, status: { confirmed: true } } as TxnOutput, shortfallSats: 230, automatic: true } });
      const line = (): string => (fixture.nativeElement.querySelector('[data-testid="inscribe-raresat-padding"]')?.textContent ?? '').replace(/\s+/g, ' ');
      redraw();
      expect(line()).toContain(', 21 000 sats. No action needed.');
      conversions$.next(liveRate());
      redraw();
      expect(line()).toContain(', 21 000 sats ($10.50). No action needed.');
    });

    it('a scan failure sets an error and leaves no rows', async () => {
      findRareSatsInOutputsImpl = async () => { throw new Error('ord down'); };
      await component.scanForRareSats(ORDINALS_ADDRESS);
      expect(component.rareSatError).toBeTruthy();
      expect(component.rareSatRows).toBeNull();
    });


    // --- satTarget construction (needs a connected wallet + content) ---
    const VALID_DELEGATE = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
    const withWalletAndContent = () => {
      walletSubject.next(wallet());        // ordinalsPublicKey present on the default helper
      fixture.detectChanges();
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange(VALID_DELEGATE); // content for the satTarget to ride on
    };
    const lastContent = () => {
      const calls = setContentSpy.mock.calls;
      return calls.length ? calls[calls.length - 1][0] : undefined;
    };

    it('picking a no-padding rare sat threads an in-utxo satTarget onto the content', async () => {
      withWalletAndContent();
      findRareSatsInOutputsImpl = async () => [row({ address: ORDINALS_ADDRESS, rareSat: { sat: 5, offset: 900, rarity: 'rare' } })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      component.pickRareSat(component.rareSatCandidates[0]);
      expect(component.rareSatBlocked).toBe(false);
      expect(lastContent()?.satTarget?.kind).toBe('in-utxo');
      // clearing removes the satTarget again
      component.clearRareSat();
      expect(lastContent()?.satTarget).toBeUndefined();
    });

    it('a key mismatch blocks the mint with a reason and no satTarget', async () => {
      withWalletAndContent();
      // The rare sat sits at a taproot address this wallet holds no key for.
      findRareSatsInOutputsImpl = async () => [row({ address: FOREIGN_TAPROOT, rareSat: { sat: 5, offset: 900, rarity: 'rare' } })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      component.pickRareSat(component.rareSatCandidates[0]);
      expect(component.rareSatBlocked).toBe(true);
      expect(component.rareSatBlockReason).toContain("not at your wallet's ordinals address");
      expect(lastContent()?.satTarget).toBeUndefined();
    });

    it('a sat below the dust floor still threads a satTarget (orchestrator pads it, no block)', async () => {
      withWalletAndContent();
      findRareSatsInOutputsImpl = async () => [row({ address: ORDINALS_ADDRESS, rareSat: { sat: 5, offset: 100, rarity: 'epic' } })];
      await component.scanForRareSats(ORDINALS_ADDRESS);
      component.pickRareSat(component.rareSatCandidates[0]);
      expect(component.rareSatBlocked).toBe(false);            // padding is the orchestrator's job now
      expect(lastContent()?.satTarget?.kind).toBe('in-utxo');  // target still threaded
    });
  });

  describe('Batch mode (several files in one commit)', () => {
    const lastBatch = () => {
      const calls = setBatchSpy.mock.calls;
      return calls.length ? calls[calls.length - 1][0] : undefined;
    };

    it('toggling batch on clears single content; off clears the batch', () => {
      component.toggleBatchMode(true);
      expect(component.batchMode).toBe(true);
      expect(setContentSpy).toHaveBeenCalledWith(null);
      component.toggleBatchMode(false);
      expect(component.batchMode).toBe(false);
      expect(setBatchSpy).toHaveBeenCalledWith(null);
    });

    it('adding files builds a separate-outputs batch, one file inscription each', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png'), pngFile(8, 'b.png')]);
      expect(component.batchFiles.length).toBe(2);
      expect(component.hasContent).toBe(true);
      const batch = lastBatch();
      expect(batch.mode).toBe('separate-outputs');
      expect(batch.inscriptions.length).toBe(2);
      expect(batch.inscriptions[0].source.kind).toBe('file');
      expect(batch.inscriptions[0].source.contentType).toBe('image/png');
    });

    it('a JavaScript file is skipped from the batch with a note', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([jsFile(), pngFile(8, 'ok.png')]);
      expect(component.batchFiles.length).toBe(1);          // only the png
      expect(component.batchError).toContain('Skipped');
      expect(lastBatch().inscriptions.length).toBe(1);
    });

    it('350 KB is the cap for all files together: a file that would push the batch over it is skipped', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(200_000, 'a.png'), pngFile(150_000, 'b.png'), pngFile(1, 'c.png')]);
      expect(component.batchFiles.map((f) => f.name)).toEqual(['a.png', 'b.png']);
      expect(component.batchTotalBytes).toBe(350_000);
      expect(component.batchError).toContain('Skipped c.png');
      expect(component.batchError).toContain('350 KB');
      expect(lastBatch().inscriptions.length).toBe(2);
    });

    it('inscribeBatch refuses a batch over 350 KB in total and does not mint', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(200_000, 'a.png')]);
      // A batch assembled past the add-time check (two entries of 200 KB).
      component.batchFiles = [...component.batchFiles, { ...component.batchFiles[0], name: 'b.png' }];
      await priced();
      component.inscribe(wallet());
      expect(component.mintGateError).toContain('350 KB');
      expect(mintSpy).not.toHaveBeenCalled();
    });

    it('removeBatchFile and clearBatch shrink / empty the batch', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png'), pngFile(8, 'b.png')]);
      component.removeBatchFile(0);
      expect(component.batchFiles.length).toBe(1);
      component.clearBatch();
      expect(component.batchFiles.length).toBe(0);
      expect(setBatchSpy).toHaveBeenCalledWith(null);
    });

    it('postage and commit-fee thread onto the batch when set', async () => {
      component.toggleBatchMode(true);
      component.postageControl.setValue(3000);
      component.commitFeeRateControl.setValue(4);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      const batch = lastBatch();
      expect(batch.postageSats).toBe(3000);
      expect(batch.commitFeeRatePerVbyte).toBe(4);
    });

    it('inscribeBatch gates every entry: minting proceeds when the gate passes', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      await priced();
      component.inscribe(wallet());
      expect(mintSpy).toHaveBeenCalled();
    });

    it('inscribeBatch blocks with an error and does not mint when the gate fails', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      // The entry's destination is a testnet address on a mainnet page.
      component.setBatchEntryDestination(0, TESTNET_ADDRESS);
      await priced();
      component.inscribe(wallet());
      expect(component.mintGateError).toContain('refused');
      expect(mintSpy).not.toHaveBeenCalled();
    });

    it('per-entry title and destination thread onto that batch inscription', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png'), pngFile(8, 'b.png')]);
      component.setBatchEntryTitle(0, 'Cat #1');
      component.setBatchEntryDestination(1, 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
      const batch = lastBatch();
      expect(batch.inscriptions[0].title).toBe('Cat #1');
      expect(batch.inscriptions[0].destination).toBeUndefined();       // entry 0 has no destination
      expect(batch.inscriptions[1].destination).toBe('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
      expect(batch.inscriptions[1].title).toBeUndefined();             // entry 1 has no title
    });

    it('an invalid destination flags the row and blocks the mint; a valid one clears it', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      component.setBatchEntryDestination(0, 'not-an-address');
      expect(component.batchEntryDestinationInvalid('not-an-address')).toBe(true);
      expect(component.batchInvalid).toBe(true);
      component.setBatchEntryDestination(0, 'bc1p64fa7mjsvlfcutnfapwhxyuvchxgk22l4at7xsh4z02tuuqwaj5syt6x2e');
      expect(component.batchInvalid).toBe(false);
    });

    it('parent ids thread onto the batch as parentIds; a malformed one blocks', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      component.addBatchParentRow();
      component.onBatchParentIdChange(0, 'a'.repeat(64) + 'i0');
      expect(lastBatch().parentIds).toEqual(['a'.repeat(64) + 'i0']);
      expect(component.batchParentsInvalid).toBe(false);
      component.addBatchParentRow();
      component.onBatchParentIdChange(1, 'not-an-id');
      expect(component.batchParentIdInvalid('not-an-id')).toBe(true);
      expect(component.batchParentsInvalid).toBe(true);
      // a malformed parent is dropped from the wire, valid one stays
      expect(lastBatch().parentIds).toEqual(['a'.repeat(64) + 'i0']);
    });
  });

  it("a parent's value carries the fiat half, and stands in sats without a rate", async () => {
    component.toggleBatchMode(true);
    await (component as unknown as { addBatchFiles(f: File[]): Promise<void> }).addBatchFiles([pngFile(8, 'a.png')]);
    emit({ parents: [{ id: 'a'.repeat(64) + 'i0', address: ORDINALS_ADDRESS, value: 21_000 }] as unknown as InscribeSnapshot['parents'] });
    const line = (): string => (fixture.nativeElement.querySelector('[data-testid="inscribe-batch-parents-resolved"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    redraw();
    expect(line()).toBe(`✓ parent aaaaaaaa…aaaaaai0 at ${ORDINALS_ADDRESS.slice(0, 8)}…${ORDINALS_ADDRESS.slice(-8)}, 21 000 sats, returns to itself`);
    // Both are shortened: the whole value is in the tooltip, and one tap away in a new tab, so the form stays.
    const link = (id: string): HTMLAnchorElement => fixture.nativeElement.querySelector(`[data-testid="inscribe-batch-parent-${id}"]`);
    expect([link('id').title, link('id').target]).toEqual(['a'.repeat(64) + 'i0', '_blank']);
    expect([link('address').title, link('address').target]).toEqual([ORDINALS_ADDRESS, '_blank']);
    conversions$.next(liveRate());
    redraw();
    expect(line()).toMatch(/, 21 000 sats \(\$10\.50\), returns to itself$/);
  });

  describe('picking a coin', () => {
    const out = (v: number): TxnOutput =>
      ({ txid: String(v).repeat(64).slice(0, 64), vout: 0, value: v, status: { confirmed: true } } as TxnOutput);

    it('selectPaymentOutput REFUSES an unavailable row (handler is the authority)', () => {
      const unavailable: ViableInscribeSimulation = { paymentOutput: out(500), simulation: null, available: false, scan: { kind: 'not-scanned' }, bucket: 'unscanned' };
      component.selectPaymentOutput(unavailable);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });
  });

  describe('Parents resolution, signing indicator, userMessage', () => {
    it('threads ordinalsPublicKey onto the wallet context (parent resolution needs it)', () => {
      walletSubject.next(wallet());
      fixture.detectChanges();
      expect(setWalletSpy).toHaveBeenCalledWith(
        expect.objectContaining({ ordinalsPublicKey: hex.encode(ORDINALS_PUB) }),
      );
    });

    it('a duplicate same-identity re-emission does NOT re-drive setWallet', () => {
      // The WalletService BehaviorSubject replays the SAME wallet identity on
      // every onAccountChange (fires repeatedly on regtest). A re-fired
      // setWallet drops the orchestrator to 'loading-utxos' and tears the
      // Inscribe button out of the DOM for a frame, swallowing an in-flight
      // click. The component must dedupe.
      const w = wallet();
      walletSubject.next(w);
      fixture.detectChanges();
      const callsAfterFirst = setWalletSpy.mock.calls.length;
      walletSubject.next({ ...w }); // same identity, fresh object reference
      fixture.detectChanges();
      expect(setWalletSpy.mock.calls.length).toBe(callsAfterFirst);
    });

    it('resolvedParents surfaces snapshot.parents', () => {
      expect(component.resolvedParents()).toBeNull();
      emit({ parents: [{ id: 'a'.repeat(64) + 'i0', address: ORDINALS_ADDRESS, value: 546, outpoint: 'a'.repeat(64) + ':0' }] });
      expect(component.resolvedParents()?.[0].value).toBe(546);
    });

    it('signingMessage names the step for a two-signature batch, generic otherwise', () => {
      expect(component.signingMessage()).toContain('confirm in your wallet'); // no signing yet
      emit({ signing: { step: 2, of: 2, what: 'parent-inputs' } });
      expect(component.signingMessage()).toBe('Signature 2 of 2: approve the parent inputs in your wallet');
      emit({ signing: { step: 1, of: 1, what: 'commit' } });
      expect(component.signingMessage()).toContain('confirm in your wallet'); // single-sig stays generic
    });

    // A coin too small for the inscription is the SDK's typed
    // insufficient-funds error; the form shows its userMessage sentence,
    // never the developer message.
    it('a coin too small for the inscription shows the SDK\'s insufficient-funds sentence above the button', () => {
      // The page's own network, as its pre-connect simulation uses it.
      const network = (component as unknown as { network: Parameters<typeof toScureNetwork>[0] }).network;
      const dummy = getDummyKeypair(toScureNetwork(network));
      let thrown: unknown;
      try {
        simulateInscribeFees({
          feeRatePerVbyte: 10,
          postageSats: 546,
          body: new Uint8Array(400),
          contentType: 'text/plain',
          fundingInput: prepareInscribeFundingInput({
            utxo: { txid: 'f'.repeat(64), vout: 0, value: 600, status: { confirmed: true } } as TxnOutput,
            paymentPublicKey: dummy.dummyPublicKey, paymentAddress: dummy.addressP2WPKH, isSimulation: true, network,
          }),
          senderChangeAddress: dummy.addressP2WPKH,
          recipientAddress: dummy.addressP2TR,
          ephemeralPubkeyXonly: dummy.xOnlyDummyPublicKey,
          network,
        });
      } catch (err) { thrown = err; }
      expect(thrown instanceof InscribeInputError && thrown.code).toBe('insufficient-funds');
      const sentence = inscribeUserMessage(thrown);
      expect(sentence).not.toBe((thrown as Error).message);

      (component as any).mintAttempted = true;
      emit({ state: 'error', errorMessage: (thrown as Error).message, userMessage: sentence, userMessageParts: (thrown as InscribeInputError).userMessageParts });
      const line = (): string => ((fixture.nativeElement as HTMLElement).querySelector('[data-testid="inscribe-error-message"]')?.textContent ?? '').trim();
      fixture.detectChanges();
      expect(line()).toBe(sentence);
      // 600 sats at 50,000 dollars a bitcoin.
      conversions$.next(liveRate());
      fixture.detectChanges();
      expect(line().replace(/\s/g, ' ')).toBe('This coin holds 600 sats ($0.30), which does not cover the inscription and its fees.');
    });

    it('mintError shows the person-facing userMessage, not the developer errorMessage', () => {
      (component as any).mintAttempted = true;
      emit({ state: 'error', errorMessage: 'sat-offset-needs-padding', userMessage: 'No single coin covers the padding shortfall.' });
      expect(component.mintError()).toBe('No single coin covers the padding shortfall.');
    });
  });

  describe('Code-review fixes', () => {
    const VALID_DELEGATE = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
    const TAPROOT = 'bc1p64fa7mjsvlfcutnfapwhxyuvchxgk22l4at7xsh4z02tuuqwaj5syt6x2e';

    it('a duplicate trait name disables the inscribe button (was warn-only)', async () => {
      // everything else valid: delegate content + a clean covering coin + a valid form
      utxos = [coin('a', 100_000)];
      walletSubject.next(wallet());
      fixture.detectChanges();
      await settle();
      component.switchInscribeMode('delegate');
      component.onDelegateIdChange(VALID_DELEGATE);
      component.setFeeRate(2);
      await settle();
      expect(component.fundingCta().kind).toBe('ready');
      expect(component.mintDisabled).toBe(false);                 // baseline
      component.addTraitRow(); component.addTraitRow();
      component.onTraitNameChange(0, 'Color'); component.onTraitNameChange(1, 'Color');
      expect(component.traitDuplicateName).toBe('Color');
      expect(component.mintDisabled).toBe(true);                  // now blocked
    });

    it('inscribeBatch gates each entry with its OWN destination, not the ordinals address', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      component.setBatchEntryDestination(0, TAPROOT);
      validateSpy.mockClear();
      await priced();
      component.inscribe(wallet());
      const operation = validateSpy.mock.calls[validateSpy.mock.calls.length - 1][0].operation;
      expect(operation.kind).toBe('inscribe_batch');
      expect(operation.intent.inscriptions[0].recipient).toBe(TAPROOT);  // the entry's destination, gated
    });

    // The batch gate checks each entry's own recipient: one bad destination
    // among good ones refuses the whole batch before anything is built.
    it('a batch with mixed destinations, one on the wrong network, is refused by the batch gate and does not mint', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png'), pngFile(8, 'b.png')]);
      component.setBatchEntryDestination(0, TAPROOT);
      component.setBatchEntryDestination(1, TESTNET_ADDRESS);
      await priced();
      component.inscribe(wallet());
      const operation = validateSpy.mock.calls[validateSpy.mock.calls.length - 1][0].operation;
      expect(operation.intent.inscriptions.map((e: { recipient?: string }) => e.recipient)).toEqual([TAPROOT, TESTNET_ADDRESS]);
      expect(component.mintGateError).toContain('recipient-wrong-network');
      expect(mintSpy).not.toHaveBeenCalled();
    });

    it('inscribeBatch gates the ordinals address when an entry has no destination', async () => {
      component.toggleBatchMode(true);
      await (component as any).addBatchFiles([pngFile(8, 'a.png')]);
      validateSpy.mockClear();
      await priced();
      component.inscribe(wallet({ ordinalsAddress: 'bc1p-ord-default' }));
      const intent = validateSpy.mock.calls[validateSpy.mock.calls.length - 1][0].operation.intent;
      expect(intent.recipient).toBe('bc1p-ord-default');
      expect(intent.inscriptions[0].recipient).toBeUndefined();   // inherits the intent's recipient
    });

    it('batchEntryDestinationInvalid is network-agnostic and rejects bad charset/garbage', () => {
      expect(component.batchEntryDestinationInvalid('')).toBe(false);                 // empty ok
      expect(component.batchEntryDestinationInvalid(TAPROOT)).toBe(false);            // mainnet bech32
      expect(component.batchEntryDestinationInvalid('bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080')).toBe(false); // regtest no longer rejected
      expect(component.batchEntryDestinationInvalid('not-an-address')).toBe(true);    // garbage
      expect(component.batchEntryDestinationInvalid('bc1' + 'b'.repeat(30))).toBe(true); // 'b' not in bech32 charset
    });

    it('a duplicate trait does not throw in the pre-connect estimate (simEnvelopeFields catches)', async () => {
      await (component as any).handleFile(pngFile()); // a file so recomputePreConnectCost runs the sim
      component.addTraitRow(); component.addTraitRow();
      component.onTraitNameChange(0, 'Color');
      expect(() => component.onTraitNameChange(1, 'Color')).not.toThrow(); // dup would throw in the encoder
    });

    it('clearFile resets the Advanced options so they do not ride onto the next file', async () => {
      await (component as any).handleFile(pngFile());
      component.titleControl.setValue('Stale');
      component.addTraitRow(); component.onTraitNameChange(0, 'x');
      component.addGalleryRow(); component.onGalleryIdChange(0, 'a'.repeat(64) + 'i0');
      component.postageControl.setValue(9000);
      component.clearFile();
      expect(component.titleControl.value).toBe('');
      expect(component.traitRows.length).toBe(0);
      expect(component.galleryRows.length).toBe(0);
      expect(component.postageControl.value).toBe(546);
      expect(component.selectedRareSat).toBeNull();
    });
  });

  // A wallet outside the browser can send the commit by itself. When that cannot
  // be told and the browser could not store the pair, this page has the only copy
  // of the reveal, and the SDK's sentence tells the person to copy it.
  describe('a signed reveal the browser could not keep (commit-outcome-unknown)', () => {
    const REVEAL = { txid: 'e'.repeat(64), hex: '02000000' + 'ab'.repeat(60) };
    const failWith = async (kept: boolean): Promise<void> => {
      mintSpy.mockRejectedValueOnce(new InscribeInputError('commit-outcome-unknown', 'why', 'told', { kept }, { commit: { txid: 'c'.repeat(64), hex: '02' }, reveal: REVEAL }));
      walletSubject.next(wallet());
      await (component as any).handleFile(pngFile());
      await priced();
      component.inscribe(wallet());
      await settled();
    };
    const settled = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 0)); fixture.detectChanges(); };
    const el = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const clipboard = (writeText: jest.Mock) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    afterEach(() => { Reflect.deleteProperty(navigator, 'clipboard'); });

    it('offers exactly that reveal to copy, also after "Inscribe another"', async () => {
      const writeText = jest.fn(() => Promise.resolve());
      clipboard(writeText);
      await failWith(false);
      expect((el('inscribe-reveal-unsaved-hex') as HTMLTextAreaElement).value).toBe(REVEAL.hex);
      el('inscribe-reveal-copy')?.click();
      await settled();
      expect(writeText.mock.calls).toEqual([[REVEAL.hex]]);
      expect(el('inscribe-reveal-copy')?.textContent).toBe('Copied');
      component.inscribeAnother();
      await settled();
      expect(el('inscribe-reveal-unsaved-hex')).not.toBeNull();
    });

    it('a copy that fails says so and leaves the text to select', async () => {
      clipboard(jest.fn(() => Promise.reject(new Error('denied'))));
      await failWith(false);
      el('inscribe-reveal-copy')?.click();
      await settled();
      expect(el('inscribe-reveal-copy-failed')?.textContent).toBe('Copying did not work. Select the text here and copy it yourself.');
      expect(el('inscribe-reveal-unsaved-hex')).not.toBeNull();
    });

    it('a browser without a clipboard says so too', async () => {
      expect(navigator.clipboard).toBeUndefined();
      await failWith(false);
      el('inscribe-reveal-copy')?.click();
      await settled();
      expect(el('inscribe-reveal-copy-failed')?.textContent).toBe('Copying did not work. Select the text here and copy it yourself.');
      expect(el('inscribe-reveal-copy')?.textContent).toBe('Copy the second transaction');
    });

    it('a pair the browser kept needs no copy', async () => {
      await failWith(true);
      expect(el('inscribe-reveal-unsaved')).toBeNull();
    });
  });

  it.each([['commit', 'inscription'], ['parent-inputs', 'inscription-reveal']])('an exported %s is announced as %s', async (what, operation) => {
    const prompt = jest.spyOn(TestBed.inject(PsbtExportPromptService), 'promptForSignedPsbt').mockReturnValue(of('signed'));
    walletSubject.next(wallet());
    await (component as any).handleFile(pngFile());
    await priced();
    component.inscribe(wallet());
    const snap = (component as any).snap;
    snap.set({ ...snap(), signing: { step: 1, of: 2, what } });
    await mintSpy.mock.calls[0][0]({ base64: 'x', hex: 'y' });
    expect(prompt).toHaveBeenCalledWith({ base64: 'x', hex: 'y' }, operation);
  });

  // The commit can be out and paid for while its reveal is not. The SDK then
  // throws InscribeRevealPendingError carrying the fully signed reveal; only
  // that reveal can spend the commit output, so the page keeps it and offers a
  // resend through the same transport the orchestrator broadcasts through.
  describe('a reveal left behind (InscribeRevealPendingError)', () => {
    const REVEAL_HEX = '02000000' + 'ab'.repeat(60);
    let pending: InscribeRevealPendingError;
    let sendSpy: jest.SpyInstance;

    const el = (id: string): HTMLElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`);
    const resendButton = (): HTMLButtonElement => {
      const b = el('inscribe-reveal-resend');
      if (!(b instanceof HTMLButtonElement)) { throw new Error('resend button not rendered'); }
      return b;
    };
    const flush = async (): Promise<void> => {
      await new Promise((r) => setTimeout(r, 0));
      fixture.detectChanges();
    };

    beforeEach(async () => {
      pending = new InscribeRevealPendingError({
        commitTxId: 'c'.repeat(64),
        revealTxId: 'e'.repeat(64),
        commitAddress: ORDINALS_ADDRESS,
        // the signed commit's hex: the SDK hands both transactions to the
        // page together, so a pending reveal can be broadcast with its commit
        commitHex: '02000000' + '00'.repeat(60),
        revealHex: REVEAL_HEX,
        ephemeral: { privKey: new Uint8Array(32).fill(9), pubkeyXonly: new Uint8Array(32).fill(8) },
        reason: 'reveal not accepted after 3 attempts',
        kept: true,
      });
      const transport = (component as unknown as { transport: InscribeBroadcastTransport }).transport;
      sendSpy = jest.spyOn(transport, 'sendTransaction').mockResolvedValue('e'.repeat(64));
      mintSpy.mockRejectedValueOnce(pending);
      // The outcome alerts render inside the connected-wallet branch.
      walletSubject.next(wallet());
      await (component as any).handleFile(pngFile());
      await priced();
      component.inscribe(wallet());
      await flush();
    });

    it('keeps the signed reveal and shows the commit it belongs to, with a resend button', () => {
      expect(component.revealPending()).toBe(pending);
      expect(el('inscribe-reveal-pending')).not.toBeNull();
      // Shortened in the middle, the full txid one hover away (FAMILY_UX).
      expect(el('inscribe-reveal-pending-commit')?.textContent?.trim()).toBe('cccccccc…cccccccc');
      expect(el('inscribe-reveal-pending-commit')?.getAttribute('title')).toBe('c'.repeat(64));
      expect(el('inscribe-reveal-pending-reveal')?.textContent?.trim()).toBe('eeeeeeee…eeeeeeee');
      expect(el('inscribe-reveal-pending-reveal')?.getAttribute('title')).toBe('e'.repeat(64));
      expect(resendButton().disabled).toBe(false);
      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('tells the list below which entry the box speaks for, also when the box came with the page', () => {
      expect(component.boxedReveal()?.commitTxId).toBe('c'.repeat(64));
      component.revealPending.set(null);
      expect(component.boxedReveal()?.commitTxId).toBe('c'.repeat(64));
      TestBed.inject(WalletHistoryService).stranded.set([]);
      expect(component.boxedReveal()).toBeNull();
    });

    it('resend sends that exact signed reveal through our transport, once, and reports it in the mempool', async () => {
      resendButton().click();
      await flush();

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(REVEAL_HEX);
      expect(component.revealResendState()).toBe('sent');
      expect(el('inscribe-reveal-resend-sent')).not.toBeNull();
      expect(resendButton().disabled).toBe(true);

      await component.resendReveal();
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a node that already holds the reveal (txn-already-in-mempool) counts as sent', async () => {
      sendSpy.mockRejectedValueOnce(new Error('sendrawtransaction RPC error: {"code":-27,"message":"txn-already-in-mempool"}'));
      resendButton().click();
      await flush();

      expect(component.revealResendState()).toBe('sent');
      expect(el('inscribe-reveal-resend-failed')).toBeNull();
    });

    it('a refused resend says why, keeps the reveal and allows another try', async () => {
      sendSpy.mockRejectedValueOnce(new Error('bad-txns-inputs-missingorspent'));
      resendButton().click();
      await flush();

      expect(component.revealResendState()).toBe('failed');
      expect(el('inscribe-reveal-resend-failed')?.textContent).toContain('bad-txns-inputs-missingorspent');
      expect(component.revealPending()).toBe(pending);
      expect(resendButton().disabled).toBe(false);

      resendButton().click();
      await flush();
      expect(sendSpy).toHaveBeenCalledTimes(2);
      expect(component.revealResendState()).toBe('sent');
    });

    it('a later failed inscribe attempt does not discard the kept reveal', async () => {
      mintSpy.mockRejectedValueOnce(new Error('wallet closed the popup'));
      await priced();
      component.inscribe(wallet());
      await flush();

      expect(component.revealPending()).toBe(pending);
      expect(el('inscribe-reveal-pending')).not.toBeNull();
    });
  });
});
