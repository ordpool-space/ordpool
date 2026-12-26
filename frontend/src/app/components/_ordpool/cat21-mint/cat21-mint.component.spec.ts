/**
 * The component runs against the REAL SDK: `ordpool-sdk/core` is the same code
 * as the main entry minus the stateful service classes, and loads without the
 * wallet connectors' ESM chain that Jest's CJS runner cannot take. The real
 * `Cat21MintOrchestrator`, funding policy, fee simulator, buckets, caveat and
 * candidate-fee classifier all run here, so a change to any of them reaches
 * these assertions.
 *
 * Faked, and only these, because each is network IO or the wallet:
 * - electrs: the `Cat21Service.getUtxos` port (the `utxos` array)
 * - the content scan: the `UtxoContentScanner.classify` port (the `verdicts`
 *   map, clean when unlisted) handed to the orchestrator, plus its `states$`
 *   stream that drives the picker's per-row bucket
 * - the rune-etching lookup (`lookupRuneEtching`)
 * - the wallet: `orchestrator.mint` (signing + broadcast)
 * The three service classes are DI tokens only; TestBed supplies the doubles.
 *
 * Snapshots only the wallet can produce (minting progress, a success txid, a
 * mint rejection, the SDK's per-coin candidateFees / resolved verdict) are set
 * through `emit`, whose base is the REAL orchestrator's current snapshot and
 * whose override is typed `Partial<MintSnapshot>`, so a renamed or removed SDK
 * field fails here.
 */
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
    // Token-only classes — TestBed replaces them via { provide: X, useValue }.
    Cat21ApiService: class Cat21ApiService {},
    Cat21Service: class Cat21Service {},
    UtxoContentScanner: class UtxoContentScanner {},
    WalletService: class WalletService {},
    // IO: the rune-etching lookup. Defaults to 'unavailable' (no link,
    // deterministic) so panel-render tests stay stable; F3/F4 spy on it.
    lookupRuneEtching: jest.fn(async () => ({ kind: 'unavailable' as const })),
    // Observed, not replaced: the real clamp-and-delegate helper runs and the
    // D-block reads the rate it was handed (the SDK owns the vsize number).
    calculateRecommendedFundingSats: jest.fn(core.calculateRecommendedFundingSats),
  };
});

// jsdom has no fetch, and the SDK takes it when the page's node ports are made; no case here asks the node.
globalThis.fetch ??= jest.fn(() => Promise.reject(new Error('unexpected request in spec')));

import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import * as fs from 'fs';
import * as path from 'path';
import type { WritableSignal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  AUTO_SCAN_MAX_VALUE_SAT, Cat21ApiService, Cat21MintOrchestrator, Cat21Service, KnownOrdinalWalletType,
  calculateRecommendedFundingSats, lookupRuneEtching, UtxoContentScanner, WalletService, singleAddressCaveat,
  type MintSnapshot, type RecommendedFees, type SimulateTransactionResult, type TxnOutput, type UtxoAssetDetail,
  type UtxoClassification, type UtxoScanBucket, type UtxoScanState, type WalletInfo,
  txFailureFields, coinCardView, shortenIdentifier, coinAssetLines, LEDGER_LABELS, assetConsentRequest, Network,
} from 'ordpool-sdk';
import { bitcoinNetwork, cat21Config } from '@app/services/ordinals/sdk-tokens';

import { Cat21MintComponent, ViableSimulation } from './cat21-mint.component';
import { catUtxoContentOf } from '../cat-utxo-content.spec-util';
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';

/** An element's text, whitespace collapsed. */
const textOf = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

// -------------------------------------------------------------------------
// Real keys, so the real simulator and funding policy accept the wallet.
// -------------------------------------------------------------------------

const PAYMENT_PRIV = new Uint8Array(32).fill(1);
const ORDINALS_PRIV = new Uint8Array(32).fill(2);
const PAYMENT_PUB = secp256k1.getPublicKey(PAYMENT_PRIV, true);
const ORDINALS_PUB = secp256k1.getPublicKey(ORDINALS_PRIV, true);
const PAYMENT_ADDRESS = btc.p2wpkh(PAYMENT_PUB).address as string;
const ORDINALS_ADDRESS = btc.p2tr(ORDINALS_PUB.slice(1)).address as string;

// -------------------------------------------------------------------------
// Fixture builders
// -------------------------------------------------------------------------

function utxo(over: Partial<TxnOutput> = {}): TxnOutput {
  return {
    txid: 'a'.repeat(64),
    vout: 0,
    value: 50_000,
    status: { confirmed: true, block_height: 800_000, block_hash: 'b'.repeat(64), block_time: 1_700_000_000 },
    ...over,
  };
}

function simulation(over: Partial<SimulateTransactionResult> = {}): SimulateTransactionResult {
  return {
    finalTransactionFee: 200n,
    amountToRecipient: 546n,
    singleInputAmount: 50_000n,
    changeAmount: 49_254n,
    vsize: 150,
    tx: {} as SimulateTransactionResult['tx'],
    ...over,
  };
}

function wallet(over: Partial<WalletInfo> = {}): WalletInfo {
  return {
    type: KnownOrdinalWalletType.xverse,
    ordinalsAddress: ORDINALS_ADDRESS,
    paymentAddress: PAYMENT_ADDRESS,
    paymentPublicKey: hex.encode(PAYMENT_PUB),
    ordinalsPublicKey: hex.encode(ORDINALS_PUB),
    signingSupported: true,
    ...over,
  } as WalletInfo;
}

function fees(over: Partial<RecommendedFees> = {}): RecommendedFees {
  return { fastestFee: 5, halfHourFee: 3, hourFee: 1, economyFee: 1, minimumFee: 1, ...over };
}

const outpoint = (u: TxnOutput) => `${u.txid}:${u.vout}`;

/** An `AnnotatedFundingUtxo`: a coin carrying the SDK's content bucket (+ assets),
 *  the shape `fundingRecommendation.candidates`/`recommended` hold. */
type Annotated = TxnOutput & { bucket: UtxoScanBucket; assets?: UtxoAssetDetail };
function annotatedCoin(u: TxnOutput, bucket: UtxoScanBucket = 'clean', assets?: UtxoAssetDetail): Annotated {
  return { ...u, bucket, ...(assets ? { assets } : {}) };
}

// Wired as the constructed orchestrator's `getUtxos` + `broadcast` ports.
class Cat21ServiceStub {
  utxos: TxnOutput[] = [];
  getUtxos = jest.fn((_: string) => of(this.utxos));
  postTransaction = jest.fn((_: string) => of('t'.repeat(64)));
}

// The content-scan port (orchestrator `scan`) AND the picker's per-row bucket
// source (`states$`). `classify` reads `verdicts` (clean when unlisted).
class ScannerStub {
  readonly statesSubject = new BehaviorSubject<ReadonlyMap<string, UtxoScanState>>(new Map());
  readonly states$ = this.statesSubject.asObservable();
  verdicts = new Map<string, UtxoClassification>();
  scan = jest.fn((_: string) => of<UtxoScanState>({ kind: 'scanned-clean' }));
  autoScan = jest.fn((_: unknown[]) => undefined);
  reset = jest.fn(() => { this.statesSubject.next(new Map()); this.verdicts.clear(); });
  getState = jest.fn((o: string): UtxoScanState => this.statesSubject.value.get(o) ?? { kind: 'not-scanned' });
  classify = jest.fn(async (o: string): Promise<UtxoClassification> => this.verdicts.get(o) ?? 'clean');
  // What sits on the funding coin's first sat, where the new cat lands, as the real scanner reads it for the same verdict.
  inspectCatUtxo = jest.fn(async (o: string) => catUtxoContentOf(o, this.verdicts.get(o) ?? 'clean'));

  setStates(states: Iterable<[string, UtxoScanState]>): void {
    this.statesSubject.next(new Map(states));
  }
}

class WalletServiceStub {
  readonly connectedWalletSubject = new BehaviorSubject<WalletInfo | null>(null);
  readonly connectedWallet$ = this.connectedWalletSubject.asObservable();
  readonly wallets$ = new BehaviorSubject({ installedWallets: [], notInstalledWallets: [] }).asObservable();
  connectWallet = jest.fn();
  disconnectWallet = jest.fn();
  requestWalletConnect = jest.fn();
}

class StateServiceStub {
  readonly recommendedFeesSubject = new Subject<RecommendedFees>();
  readonly recommendedFees$ = this.recommendedFeesSubject.asObservable();
  readonly conversions$ = new BehaviorSubject<Record<string, number> | null>(null);
  readonly fiatCurrency$ = of('USD');
}

class Cat21ApiServiceStub {
  getStatus = jest.fn(() => of(null));
  getLatestCatNumbers = jest.fn((_: number) => of({ catNumbers: [] as number[] }));
  getCatImageUrl = jest.fn((n: number) => `/api/cat/${n}/image.svg`);
}

class SeoServiceStub {
  setTitle = jest.fn();
  resetTitle = jest.fn();
  setDescription = jest.fn();
  resetDescription = jest.fn();
}

const calcSpy = calculateRecommendedFundingSats as unknown as jest.Mock;

// -------------------------------------------------------------------------

describe('Cat21MintComponent (ordpool.space /cat21-mint)', () => {
  let orchestrator: Cat21MintOrchestrator;
  let scanner: ScannerStub;
  let wallets: WalletServiceStub;
  let stateSvc: StateServiceStub;
  let cat21: Cat21ServiceStub;
  let cat21Api: Cat21ApiServiceStub;
  let fixture: ComponentFixture<Cat21MintComponent>;
  let component: Cat21MintComponent;
  let mintSpy: jest.SpyInstance;

  // Same minimal sentinel template as the cat21.space spec uses.
  const TEST_TEMPLATE = `
    @if (!(connectedWallet$ | async)) {
      <div data-testid="mint-cta">connect</div>
    } @else if (utxoLoading()) {
      <div data-testid="mint-loading">loading</div>
    } @else if (utxoError()) {
      <div data-testid="utxo-error">{{ utxoError() }}</div>
    } @else if (mintCat21Success()) {
      <div data-testid="mint-success">{{ mintCat21Success()?.txId }}</div>
    } @else {
      <div data-testid="ready">
        <span data-testid="funding">{{ recommendedFundingSats }}</span>
        <span data-testid="single-addr">{{ isSingleAddressWallet((connectedWallet$ | async) || undefined) }}</span>
        <span data-testid="bucket">{{ selectedPaymentOutput?.bucket }}</span>
        @if (mintCat21Error()) {<span data-testid="mint-error">{{ mintCat21Error() }}</span>}
      </div>
    }
  `;

  /**
   * Set a snapshot the orchestrator cannot be driven into through its IO ports
   * alone (minting progress, a success txid, a mint error, the per-coin
   * candidateFees, a resolved verdict). Base = the REAL snapshot, override typed
   * `Partial<MintSnapshot>`, so an SDK field rename fails to compile here.
   */
  function emit(over: Partial<MintSnapshot>): void {
    (component as unknown as { snap: WritableSignal<MintSnapshot> }).snap.set({ ...orchestrator.getSnapshot(), ...over });
    (component as unknown as { simulationsSubject: BehaviorSubject<MintSnapshot['simulations']> })
      .simulationsSubject.next((over.simulations ?? orchestrator.getSnapshot().simulations));
    fixture.detectChanges();
  }

  /** Lets the real orchestrator's async UTXO load + recompute settle. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); }
    fixture.detectChanges();
  }

  async function configure(): Promise<void> {
    scanner = new ScannerStub();
    wallets = new WalletServiceStub();
    stateSvc = new StateServiceStub();
    cat21 = new Cat21ServiceStub();
    cat21Api = new Cat21ApiServiceStub();
    await TestBed.configureTestingModule({
      imports: [...ORDPOOL_FORMAT_PIPES],
      declarations: [Cat21MintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent],
      providers: [
        { provide: Cat21Service, useValue: cat21 },
        { provide: bitcoinNetwork, useValue: 'mainnet' },
        { provide: UtxoContentScanner, useValue: scanner },
        { provide: WalletService, useValue: wallets },
        { provide: StateService, useValue: stateSvc },
        { provide: Cat21ApiService, useValue: cat21Api },
        { provide: SeoService, useValue: new SeoServiceStub() },
        {
          provide: cat21Config,
          useValue: {
            mempoolApiUrl: 'http://test-mempool', cat21ApiUrl: 'http://test-cat21',
            ordApiUrl: 'http://test-ord', cat21OrdApiUrl: 'http://test-cat21-ord',
          },
        },
      ],
    })
      .overrideComponent(Cat21MintComponent, { set: { template: TEST_TEMPLATE } })
      .compileComponents();
    fixture = TestBed.createComponent(Cat21MintComponent);
    component = fixture.componentInstance;
    orchestrator = (component as unknown as { orchestrator: Cat21MintOrchestrator }).orchestrator;
    // The wallet is the only mocked method: signing + broadcast.
    mintSpy = jest.spyOn(orchestrator, 'mint').mockResolvedValue(
      { txId: 't'.repeat(64) } as Awaited<ReturnType<Cat21MintOrchestrator['mint']>>,
    );
    wallets.connectedWalletSubject.next(null);
    fixture.detectChanges();
  }

  /** Connect the default xverse wallet and let the orchestrator settle to ready. */
  async function connect(w: WalletInfo = wallet()): Promise<void> {
    wallets.connectedWalletSubject.next(w);
    await settle();
  }

  /**
   * Fund the orchestrator through its real IO: give electrs these coins (clean
   * unless named in `verdicts`), connect `w`, set the fee, let it simulate and
   * classify. Also mirrors each coin's scan state into the picker's `states$`.
   */
  const walletKey = (w: WalletInfo | null) =>
    w ? `${w.type}|${w.ordinalsAddress}|${w.paymentAddress}|${w.paymentPublicKey}` : null;

  async function fund(
    coins: { u: TxnOutput; scan?: UtxoScanState; verdict?: UtxoClassification }[],
    w: WalletInfo = wallet(),
    feeRate = 5,
  ): Promise<void> {
    cat21.utxos = coins.map((c) => c.u);
    coins.forEach((c) => { if (c.verdict) { scanner.verdicts.set(outpoint(c.u), c.verdict); } });
    // If this identity is already connected (a describe beforeEach connected it),
    // the component dedupes a re-emission, so reload through the orchestrator's
    // own refresh (what the funding poll does) instead of re-pushing the wallet.
    if (walletKey(wallets.connectedWalletSubject.value) === walletKey(w)) {
      await orchestrator.refreshUtxos();
    } else {
      wallets.connectedWalletSubject.next(w);
    }
    await settle();
    component.setFeeRate(feeRate);
    await settle();
    scanner.setStates(coins.map((c) => [outpoint(c.u), c.scan ?? { kind: 'scanned-clean' }]));
    component.paymentOutputs$.subscribe().unsubscribe();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    calcSpy.mockClear();
    (lookupRuneEtching as jest.Mock).mockClear();
    await configure();
  });

  // -------------------------------------------------------------------
  // A. Disconnected wallet
  // -------------------------------------------------------------------

  describe('A. wallet not connected', () => {
    it('A1: renders connect CTA, no ready block', () => {
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('[data-testid="mint-cta"]')).toBeTruthy();
      expect(el.querySelector('[data-testid="ready"]')).toBeNull();
    });
  });

  // -------------------------------------------------------------------
  // B. Loading state
  // -------------------------------------------------------------------

  describe('B. wallet connected, loading UTXOs', () => {
    it('B1: utxoLoading() projects state==="loading-utxos"', async () => {
      await connect();
      emit({ state: 'loading-utxos' });
      expect(component.utxoLoading()).toBe(true);
      expect(fixture.nativeElement.querySelector('[data-testid="mint-loading"]')).toBeTruthy();
    });
  });

  // -------------------------------------------------------------------
  // C. Error attribution
  // -------------------------------------------------------------------

  describe('C. error attribution (utxo-load vs mint)', () => {
    it('C1: error before mint attempt → utxoError populated', async () => {
      await connect();
      emit({ state: 'error', errorMessage: 'utxo fetch failed', ...txFailureFields('utxo fetch failed') });
      expect(component.utxoError()).toBe(txFailureFields('utxo fetch failed').userMessage);
      expect(component.mintCat21Error()).toBe('');
    });

    it('C2: error after mint attempt → mintCat21Error populated', async () => {
      await fund([{ u: utxo() }]);
      component.mintCat21(wallet());
      emit({ state: 'error', errorMessage: 'user cancelled', ...txFailureFields('user cancelled') });
      expect(component.mintCat21Error()).toBe(txFailureFields('user cancelled').userMessage);
      expect(component.utxoError()).toBe('');
    });
  });

  // -------------------------------------------------------------------
  // D. recommendedFundingSats — the component clamps the fee rate, then
  //    delegates to the real SDK helper (wrapped in a spy so the clamp is
  //    observable without pinning the SDK's vsize formula).
  // -------------------------------------------------------------------

  describe('D. recommendedFundingSats — clamp + delegate', () => {
    it('D1: passes a valid fee rate straight through to the SDK helper', () => {
      component.cfeeRate.setValue(5);
      void component.recommendedFundingSats;
      expect(calcSpy).toHaveBeenLastCalledWith(5);
    });

    it('D2: clamps a non-positive fee rate to 1 before calling the helper', () => {
      component.cfeeRate.setValue(0);
      void component.recommendedFundingSats;
      expect(calcSpy).toHaveBeenLastCalledWith(1);
    });

    it('D3: clamps a non-finite fee rate to 1 before calling the helper', () => {
      component.cfeeRate.setValue(null as unknown as number);
      void component.recommendedFundingSats;
      expect(calcSpy).toHaveBeenLastCalledWith(1);
    });
  });

  // -------------------------------------------------------------------
  // E. No consumer-side funding auto-pick (defers to the SDK safe-auto)
  // -------------------------------------------------------------------

  describe('E. no consumer-side funding auto-pick (defers to the SDK safe-auto)', () => {
    const big = (v: number) => utxo({ txid: String(v).repeat(64).slice(0, 64), value: v });

    it('E1: does NOT auto-pick when only clean coins are present', async () => {
      await fund([
        { u: big(80_000), scan: { kind: 'scanned-clean' } },
        { u: big(20_000), scan: { kind: 'scanned-clean' } },
      ]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });

    it('E2: does NOT auto-pick an unscanned coin (the exact footgun)', async () => {
      await fund([
        { u: big(80_000), scan: { kind: 'not-scanned' } },
        { u: big(20_000), scan: { kind: 'not-scanned' } },
      ]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });

    it('E3: does NOT auto-pick across a mixed clean+unscanned+assets list', async () => {
      await fund([
        { u: big(90_000), scan: { kind: 'scanned-with-assets', content: { outpoint: 'a:0', inscriptionIds: ['i'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } },
        { u: big(70_000), scan: { kind: 'not-scanned' } },
        { u: big(5_000), scan: { kind: 'scanned-clean' } },
      ]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });

    it('E4: does NOT auto-pick when only asset-bearing coins are present', async () => {
      await fund([
        { u: big(80_000), scan: { kind: 'scanned-with-assets', content: { outpoint: 'a:0', inscriptionIds: ['i'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } },
        { u: big(20_000), scan: { kind: 'scanned-with-assets', content: { outpoint: 'b:0', inscriptionIds: [], runes: { RUNE: {} }, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } },
      ]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });

    it('E5: an explicit user pick is honored and forwarded to the orchestrator', async () => {
      const chosen = big(20_000);
      await fund([
        { u: big(80_000), scan: { kind: 'scanned-clean' } },
        { u: chosen, scan: { kind: 'scanned-clean' } },
      ]);
      component.selectPaymentOutput({ paymentOutput: chosen, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
      await settle();
      expect(component.selectedPaymentOutput!.paymentOutput.value).toBe(20_000);
      expect(orchestrator.getSnapshot().selectedUtxo!.value).toBe(20_000);
    });

    it('E6: an explicit user pick survives a row re-emit if still present', async () => {
      const smaller = big(20_000);
      await fund([
        { u: big(80_000), scan: { kind: 'scanned-clean' } },
        { u: smaller, scan: { kind: 'scanned-clean' } },
      ]);
      component.selectPaymentOutput({ paymentOutput: smaller, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
      await settle();
      await orchestrator.refreshUtxos();
      await settle();
      scanner.setStates([
        [outpoint(big(80_000)), { kind: 'scanned-clean' }],
        [outpoint(smaller), { kind: 'scanned-clean' }],
      ]);
      component.paymentOutputs$.subscribe().unsubscribe();
      fixture.detectChanges();
      expect(component.selectedPaymentOutput!.paymentOutput.value).toBe(20_000);
      expect(orchestrator.getSnapshot().selectedUtxo!.value).toBe(20_000);
    });

    it('E7: a user pick the SDK drops as gone clears the local display without a consumer-side re-drive', async () => {
      const setSelSpy = jest.spyOn(orchestrator, 'setSelectedUtxo');
      const gone = big(20_000);
      await fund([
        { u: big(80_000), scan: { kind: 'scanned-clean' } },
        { u: gone, scan: { kind: 'scanned-clean' } },
      ]);
      component.selectPaymentOutput({ paymentOutput: gone, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
      await settle();
      expect(setSelSpy).toHaveBeenCalledTimes(1);
      // The coin leaves the wallet; the SDK recompute names the dropped pick.
      cat21.utxos = [big(80_000)];
      await orchestrator.refreshUtxos();
      await settle();
      scanner.setStates([[outpoint(big(80_000)), { kind: 'scanned-clean' }]]);
      component.paymentOutputs$.subscribe().unsubscribe();
      fixture.detectChanges();
      expect(component.selectedPaymentOutput).toBeUndefined();
      // The consumer does NOT re-decide the selection: no second setSelectedUtxo.
      expect(setSelSpy).toHaveBeenCalledTimes(1);
    });

    it('E8: empty row list clears any pick', async () => {
      await fund([{ u: big(80_000), scan: { kind: 'scanned-clean' } }]);
      cat21.utxos = [];
      await orchestrator.refreshUtxos();
      await settle();
      scanner.setStates([]);
      component.paymentOutputs$.subscribe().unsubscribe();
      fixture.detectChanges();
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });
  });

  // -------------------------------------------------------------------
  // E-FUND. funding-status gating (mint-button enable + notices). The
  //   component DERIVES the CTA from the snapshot's resolved verdict +
  //   recommendation; those SDK-shaped values are injected via emit so the
  //   derivation (not the policy, which the SDK + the sibling specs pin) is
  //   what is tested.
  // -------------------------------------------------------------------

  describe('E-FUND. funding-status gating', () => {
    type Rec = MintSnapshot['fundingRecommendation'];
    const rec = (status: Rec['status'], over: Partial<Rec> = {}) =>
      emit({ fundingRecommendation: { status, recommended: null, candidates: [], ...over } as Rec });
    const resolved = (status: MintSnapshot['resolvedFundingStatus'], u: MintSnapshot['resolvedFundingUtxo'] = null) =>
      emit({ resolvedFundingStatus: status, resolvedFundingUtxo: u });

    beforeEach(async () => { await connect(); });

    it('fundingStatus() mirrors the orchestrator recommendation (raw topology mirror)', () => {
      rec('expert-required');
      expect(component.fundingStatus()).toBe('expert-required');
      rec('insufficient');
      expect(component.fundingStatus()).toBe('insufficient');
    });

    it('hasFundingSource() is true on resolved status ready (safe-auto funds, no manual pick needed)', () => {
      resolved('ready');
      expect(component.hasFundingSource()).toBe(true);
      expect(component.fundingCta().kind).toBe('ready');
    });

    it('hasFundingSource() is true on resolved asset-notice (a dirty coin WILL be spent, CTA enabled WITH notice)', () => {
      resolved('asset-notice');
      expect(component.hasFundingSource()).toBe(true);
      expect(component.fundingCta().kind).toBe('notice');
    });

    it('hasFundingSource() is false on resolved expert-required (mint button stays disabled)', () => {
      resolved('expert-required');
      expect(component.hasFundingSource()).toBe(false);
      expect(component.fundingCta().kind).toBe('warning');
    });

    it('hasFundingSource() is false on resolved insufficient / scanning / null (pre-scan)', () => {
      resolved('insufficient');
      expect(component.hasFundingSource()).toBe(false);
      resolved('scanning');
      expect(component.hasFundingSource()).toBe(false);
      expect(component.fundingCta().kind).toBe('scanning');
      resolved(null);
      expect(component.hasFundingSource()).toBe(false);
      expect(component.fundingCta().kind).toBe('scanning');
    });

    it('the CTA follows the RESOLVED coin verdict, not the topology recommendation: a manual dirty pick that recomputes to asset-notice is enabled WITH the assets named (no silent short-circuit to ready)', () => {
      rec('expert-required');
      resolved('expert-required');
      expect(component.hasFundingSource()).toBe(false);
      const dirty = utxo({ value: 50_000 });
      const annotated = annotatedCoin(dirty, 'assets', { inscriptionIds: ['abci0'], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false });
      emit({
        fundingRecommendation: { status: 'expert-required', recommended: null, candidates: [annotated] },
        // The SDK hands the spent coin over annotated: bucket plus named assets.
        resolvedFundingStatus: 'asset-notice', resolvedFundingUtxo: annotated,
      });
      expect(component.hasFundingSource()).toBe(true);
      expect(component.fundingCta().kind).toBe('notice');
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual(['abci0']);
    });

    // Seam for the SDK's resolved-coin assets (audit B1): after an explicit
    // pick, the coin that will be spent differs from the recommendation. The
    // notice must name what is on the SPENT coin; naming the recommended
    // coin's assets would inform the reader about a coin that is not spent.
    it('after an explicit pick the notice names the assets of the coin that will be spent, not the recommended coin', () => {
      const recommended = annotatedCoin(utxo({ txid: 'a'.repeat(64), value: 30_000 }), 'assets',
        { inscriptionIds: ['recommendedi0'], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false });
      const picked = annotatedCoin(utxo({ txid: 'b'.repeat(64), value: 60_000 }), 'assets',
        { inscriptionIds: ['pickedi0'], runeBalances: null, runeNames: ['PICKED•RUNE'], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false });
      emit({
        fundingRecommendation: { status: 'asset-notice', recommended, candidates: [recommended, picked] },
        resolvedFundingStatus: 'asset-notice', resolvedFundingUtxo: picked,
      });
      expect(component.fundingCta().kind).toBe('notice');
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Inscription')).map((l) => l.title)).toEqual(['pickedi0']);
      expect(component.noticeView(null)?.assetLines.filter((l) => l.text.startsWith('Rune')).map((l) => l.text.replace(/\s+/g, ' ').startsWith('Rune PICKED•RUNE'))).toEqual([true]);
    });
  });

  // -------------------------------------------------------------------
  // F. Scanner integration
  // -------------------------------------------------------------------

  describe('F. scanner integration', () => {
    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    it('F1: autoScan called with the {txid, vout, value} list on every row change', async () => {
      await fund([
        { u: utxo({ txid: 'a'.repeat(64), vout: 0, value: 5_000 }), scan: { kind: 'not-scanned' } },
        { u: utxo({ txid: 'b'.repeat(64), vout: 1, value: 90_000 }), scan: { kind: 'not-scanned' } },
      ]);
      expect(scanner.autoScan).toHaveBeenCalled();
      const calls = (scanner.autoScan as jest.Mock).mock.calls;
      const lastCall = calls[calls.length - 1][0] as { value: number }[];
      expect(lastCall.map((u) => u.value).sort()).toEqual([5_000, 90_000]);
    });

    it('F2: scanRow(row) delegates to scanner.scan with the outpoint', () => {
      const u = utxo({ txid: 'c'.repeat(64), vout: 7 });
      component.scanRow({ paymentOutput: u, simulation: simulation(), available: true, scan: { kind: 'not-scanned' }, bucket: 'unscanned' });
      expect(scanner.scan).toHaveBeenCalledWith(`${'c'.repeat(64)}:7`);
    });

    it('F3: rune-etching resolution kicks off from the row pipe on a scanned-with-assets row', async () => {
      const mockResolve = lookupRuneEtching as jest.Mock;
      mockResolve.mockClear();
      const u = utxo({ txid: 'd'.repeat(64), vout: 0, value: 90_000 });
      await fund([{ u, scan: { kind: 'scanned-with-assets', content: { outpoint: `${'d'.repeat(64)}:0`, inscriptionIds: [], runes: { ANARCHY: { amount: 1, divisibility: 0, symbol: 'X' } }, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } }]);
      expect(mockResolve).toHaveBeenCalledWith('ANARCHY', expect.objectContaining({ ordBaseUrl: 'http://test-ord' }));
    });

    it('F4: runeTxEtching is a pure read — repeated calls trigger NO extra lookups (guards the per-CD refetch bug)', async () => {
      const mockResolve = lookupRuneEtching as jest.Mock;
      const u = utxo({ txid: 'e'.repeat(64), vout: 0, value: 90_000 });
      await fund([{ u, scan: { kind: 'scanned-with-assets', content: { outpoint: `${'e'.repeat(64)}:0`, inscriptionIds: [], runes: { UNCOMMON: { amount: 1, divisibility: 0, symbol: null } }, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } }]);
      await new Promise((r) => setTimeout(r, 0));
      const callsAfterScan = mockResolve.mock.calls.length;
      component.runeTxEtching('UNCOMMON');
      component.runeTxEtching('UNCOMMON');
      component.runeTxEtching('UNCOMMON');
      expect(mockResolve.mock.calls.length).toBe(callsAfterScan);
    });
  });

  // -------------------------------------------------------------------
  // G. Bucket label rendering
  // -------------------------------------------------------------------

  describe('G. bucket labels on selectedPaymentOutput', () => {
    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    const u = utxo();

    it.each<[UtxoScanState['kind'], string]>([
      ['not-scanned', 'unscanned'],
      ['scanned-clean', 'clean'],
      ['scan-failed', 'failed'],
    ])('G1: a manual pick of a %s row carries bucket %s (no auto-pick)', async (kind, bucket) => {
      const scan = kind === 'scan-failed'
        ? { kind: 'scan-failed' as const, message: 'x' }
        : { kind } as UtxoScanState;
      await fund([{ u, scan }]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      component.selectPaymentOutput({ paymentOutput: u, simulation: simulation(), available: true, scan, bucket: bucket as ViableSimulation['bucket'] });
      await settle();
      expect(component.selectedPaymentOutput!.bucket).toBe(bucket);
    });

    it('G2: scanned-with-assets requires explicit user pick', async () => {
      const scan: UtxoScanState = { kind: 'scanned-with-assets', content: { outpoint: 'x:0', inscriptionIds: ['x'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } };
      await fund([{ u, scan }]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      component.selectPaymentOutput({ paymentOutput: u, simulation: simulation(), available: true, scan, bucket: 'assets' });
      await settle();
      expect(component.selectedPaymentOutput!.bucket).toBe('assets');
    });

    it('G3: scanning row never auto-picks but is selectable', async () => {
      await fund([{ u, scan: { kind: 'scanning' } }]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      component.selectPaymentOutput({ paymentOutput: u, simulation: simulation(), available: true, scan: { kind: 'scanning' }, bucket: 'scanning' });
      await settle();
      expect(component.selectedPaymentOutput!.bucket).toBe('scanning');
    });
  });

  // -------------------------------------------------------------------
  // H. isSingleAddressWallet detection
  // -------------------------------------------------------------------

  describe('H. isSingleAddressWallet', () => {
    it('H1: same addresses → true', () => {
      expect(component.isSingleAddressWallet(wallet({ ordinalsAddress: 'x', paymentAddress: 'x' }))).toBe(true);
    });

    it('H2: different addresses → false', () => {
      expect(component.isSingleAddressWallet(wallet({ ordinalsAddress: 'a', paymentAddress: 'b' }))).toBe(false);
    });

    it('H3: null / undefined → false', () => {
      expect(component.isSingleAddressWallet(null)).toBe(false);
      expect(component.isSingleAddressWallet(undefined)).toBe(false);
    });
  });

  // -------------------------------------------------------------------
  // I. ngOnInit — auto-seed fastestFee from recommendedFees$
  // -------------------------------------------------------------------

  describe('I. ngOnInit auto-seed fastestFee', () => {
    it('I1: first recommendedFees emission sets cfeeRate to fastestFee', () => {
      const setFeeSpy = jest.spyOn(orchestrator, 'setFeeRate');
      stateSvc.recommendedFeesSubject.next(fees({ fastestFee: 7, hourFee: 2 }));
      expect(component.cfeeRate.value).toBe(7);
      expect(setFeeSpy).toHaveBeenCalledWith(7);
    });

    it('I2: typing a new fee rate forwards to the orchestrator', () => {
      stateSvc.recommendedFeesSubject.next(fees({ fastestFee: 5, hourFee: 1 }));
      const setFeeSpy = jest.spyOn(orchestrator, 'setFeeRate');
      component.cfeeRate.setValue(2);
      expect(setFeeSpy).toHaveBeenLastCalledWith(2);
    });
  });

  // -------------------------------------------------------------------
  // J. fee-rate validator (0.1 sat/vB floor matching Bitcoin Core)
  // -------------------------------------------------------------------

  describe('J. fee-rate validator', () => {
    it('J1: accepts 0.1 sat/vB (Bitcoin Core relay floor since v29.1 / v30)', () => {
      component.cfeeRate.setValue(0.1);
      expect(component.cfeeRate.valid).toBe(true);
    });

    it('J2: rejects values below 0.1 sat/vB (would not relay)', () => {
      component.cfeeRate.setValue(0.05);
      expect(component.cfeeRate.valid).toBe(false);
      expect(component.cfeeRate.hasError('min')).toBe(true);
    });

    it('J3: accepts arbitrary rates the user types without an upper safeguard', () => {
      component.cfeeRate.setValue(0.5);
      expect(component.cfeeRate.valid).toBe(true);
      component.cfeeRate.setValue(1000);
      expect(component.cfeeRate.valid).toBe(true);
    });
  });

  // -------------------------------------------------------------------
  // K. fee-rate text input: locale-agnostic decimal entry
  // -------------------------------------------------------------------

  describe('K. fee-rate decimal entry', () => {
    it('K1: a dot decimal sets the numeric control value', () => {
      const setFeeSpy = jest.spyOn(orchestrator, 'setFeeRate');
      component.onFeeRateInput('0.2');
      expect(component.cfeeRate.value).toBe(0.2);
      expect(component.feeRateDisplay).toBe('0.2');
      expect(setFeeSpy).toHaveBeenLastCalledWith(0.2);
    });

    it('K2: a comma decimal (non-English browser) yields the same number, raw string preserved', () => {
      const setFeeSpy = jest.spyOn(orchestrator, 'setFeeRate');
      component.onFeeRateInput('0,2');
      expect(component.cfeeRate.value).toBe(0.2);
      expect(setFeeSpy).toHaveBeenLastCalledWith(0.2);
      expect(component.feeRateDisplay).toBe('0,2');
    });

    it('K3: empty input clears to null and flags required', () => {
      component.onFeeRateInput('');
      expect(component.cfeeRate.value).toBeNull();
      expect(component.cfeeRate.hasError('required')).toBe(true);
    });

    it('K4: non-numeric input clears to null and flags required (never a silent NaN)', () => {
      component.onFeeRateInput('abc');
      expect(component.cfeeRate.value).toBeNull();
      expect(component.cfeeRate.hasError('required')).toBe(true);
    });

    it('K5: below-floor and above-ceiling still validate after text entry', () => {
      component.onFeeRateInput('0,05');
      expect(component.cfeeRate.hasError('min')).toBe(true);
      component.onFeeRateInput('2000');
      expect(component.cfeeRate.hasError('max')).toBe(true);
    });

    it('K6: clicking a fee preset syncs the display to a dot string', () => {
      component.setFeeRate(1.71);
      expect(component.cfeeRate.value).toBe(1.71);
      expect(component.feeRateDisplay).toBe('1.71');
    });
  });

  // -------------------------------------------------------------------
  // L. total-spend summary
  // -------------------------------------------------------------------

  describe('L. total mint spend', () => {
    it('L1: null until the SDK resolves a coin to spend', () => {
      expect(component.totalMintSpendSats()).toBeNull();
    });

    it('L2: once the SDK spends a picked coin, it is the miner fee plus the cat postage, not just one', () => {
      const picked = utxo({ value: 80_000 });
      emit({
        simulations: [{ utxo: picked, simulation: simulation(), insufficient: false }],
        resolvedFundingUtxo: annotatedCoin(picked),
      });
      expect(component.totalMintSpendSats()).toBe(746);
    });

    it('L3: tracks the fee, so it is a real total and not a hardcoded 546', () => {
      const picked = utxo({ value: 80_000 });
      emit({
        simulations: [{ utxo: picked, simulation: simulation({ finalTransactionFee: 1_454n }), insufficient: false }],
        resolvedFundingUtxo: annotatedCoin(picked),
      });
      expect(component.totalMintSpendSats()).toBe(2_000);
    });

    it('L4: uses the AUTO-recommended source when the user has not picked (so it shows in the collapsed default)', () => {
      const r = utxo({ txid: 'r'.repeat(64), vout: 1, value: 80_000 });
      emit({
        simulations: [{ utxo: r, simulation: simulation(), insufficient: false }],
        fundingRecommendation: { status: 'auto', recommended: annotatedCoin(r), candidates: [annotatedCoin(r)] },
        resolvedFundingUtxo: annotatedCoin(r),
      });
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(component.totalMintSpendSats()).toBe(746);
    });
  });

  // -------------------------------------------------------------------
  // K. Mint command flow
  // -------------------------------------------------------------------

  describe('K. mintCat21()', () => {
    beforeEach(async () => { await fund([{ u: utxo(), scan: { kind: 'scanned-clean' } }]); });

    it('K1: mintCat21() invokes orchestrator.mint', () => {
      component.mintCat21(wallet());
      expect(mintSpy).toHaveBeenCalledTimes(1);
    });

    it.each([['sent', true], ['failed', false]])('K1b: a mint that %s is in the list below the form right after', async (_, ok) => {
      const history = TestBed.inject(WalletHistoryService);
      localStorage.clear();
      mintSpy.mockImplementationOnce(async () => {
        await history.stores.storage.save([{
          v: 2, kind: 'cat-mint', createdAt: 1, recipients: ['bc1p'], payer: 'bc1q', status: 'confirmed', tx: { txid: 'a'.repeat(64), hex: null },
        }]);
        if (!ok) { throw new Error('no answer'); }
        return { txId: 'a'.repeat(64) };
      });
      component.mintCat21(wallet());
      await new Promise((r) => setTimeout(r, 20));
      expect(history.entries().map((e) => e.kind)).toEqual(['cat-mint']);
      localStorage.clear();
    });

    it.each([['xpub', true], ['leather', false]])('K1c: a refused mint that is on no list, signed with %s: its txid is named: %s', async (type, named) => {
      localStorage.clear();
      const txid = 'b'.repeat(64);
      mintSpy.mockImplementationOnce(async () => {
        (component as unknown as { attempt: { txid: string | null } }).attempt.txid = txid;
        throw new Error('min relay fee not met');
      });
      component.mintCat21({ ...wallet(), type: type as WalletInfo['type'] });
      emit({ state: 'error', errorMessage: 'min relay fee not met', ...txFailureFields('min relay fee not met') });
      await new Promise((r) => setTimeout(r, 20));
      expect(component.unlistedTxid()).toBe(named ? txid : null);
    });

    it('K1d: a mint that went out is noted as sent', async () => {
      const noted = jest.spyOn((component as unknown as { history: WalletHistoryService }).history, 'attemptSucceeded');
      component.mintCat21(wallet());
      await new Promise((r) => setTimeout(r, 20));
      expect(noted.mock.calls).toEqual([['t'.repeat(64)]]);
    });

    it('K2: mintCat21() error is swallowed (no throw)', () => {
      mintSpy.mockRejectedValueOnce(new Error('user cancelled'));
      expect(() => component.mintCat21(wallet())).not.toThrow();
    });

    it('K3: error after mintCat21 attributes to mintCat21Error not utxoError', () => {
      component.mintCat21(wallet());
      emit({ state: 'error', errorMessage: 'cancelled', ...txFailureFields('cancelled') });
      expect(component.mintCat21Error()).toBe(txFailureFields('cancelled').userMessage);
      expect(component.utxoError()).toBe('');
    });
  });

  // -------------------------------------------------------------------
  // L. Success state
  // -------------------------------------------------------------------

  describe('L. mintCat21Success', () => {
    it('L1: success state + txId → mintCat21Success returns {txId}', async () => {
      await connect();
      emit({ state: 'success', successTxId: 'deadbeef'.repeat(8) });
      expect(component.mintCat21Success()).toEqual({ txId: 'deadbeef'.repeat(8) });
      expect(fixture.nativeElement.querySelector('[data-testid="mint-success"]')!.textContent).toContain('deadbeef'.repeat(8));
    });

    it('L2: success without txId → undefined', async () => {
      await connect();
      emit({ state: 'success', successTxId: null });
      expect(component.mintCat21Success()).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------
  // M. Helpers
  // -------------------------------------------------------------------

  describe('M. helpers', () => {
    it('M2: autoScanThreshold matches the SDK constant', () => {
      expect(component.autoScanThreshold).toBe(AUTO_SCAN_MAX_VALUE_SAT);
    });

    it('M3: toNumber converts bigint → number', () => {
      expect(component.toNumber(0n)).toBe(0);
      expect(component.toNumber(1234n)).toBe(1234);
    });

    it('M5: ordReviewBase / cat21OrdReviewBase mirror the injected cat21Config URLs', () => {
      expect(component.ordReviewBase).toBe('http://test-ord');
      expect(component.cat21OrdReviewBase).toBe('http://test-cat21-ord');
    });
  });

  // -------------------------------------------------------------------
  // MATRIX section
  // -------------------------------------------------------------------

  describe('MATRIX-A. wallet lifecycle', () => {
    it('MATRIX-A5(B): wallet swap resets scanner', () => {
      const w1 = wallet({ ordinalsAddress: 'addr-1', paymentAddress: 'pay-1' });
      const w2 = wallet({ ordinalsAddress: 'addr-2', paymentAddress: 'pay-2' });
      wallets.connectedWalletSubject.next(w1);
      fixture.detectChanges();
      scanner.reset.mockClear();
      wallets.connectedWalletSubject.next(w2);
      fixture.detectChanges();
      expect(scanner.reset).toHaveBeenCalledTimes(1);
    });

    it('MATRIX-A6(B): initial null → wallet emission does NOT reset the scanner', () => {
      scanner.reset.mockClear();
      wallets.connectedWalletSubject.next(wallet());
      fixture.detectChanges();
      expect(scanner.reset).not.toHaveBeenCalled();
    });

    it('MATRIX-A7(O): a duplicate same-identity re-emission does NOT re-drive setWallet', () => {
      const setWalletSpy = jest.spyOn(orchestrator, 'setWallet');
      const w = wallet();
      wallets.connectedWalletSubject.next(w);
      fixture.detectChanges();
      const callsAfterFirst = setWalletSpy.mock.calls.length;
      wallets.connectedWalletSubject.next({ ...w });
      fixture.detectChanges();
      expect(setWalletSpy.mock.calls.length).toBe(callsAfterFirst);
    });

    it('MATRIX-A8(O): a real identity change DOES re-drive setWallet', () => {
      const setWalletSpy = jest.spyOn(orchestrator, 'setWallet');
      const w1 = wallet({ ordinalsAddress: 'addr-1', paymentAddress: 'pay-1' });
      wallets.connectedWalletSubject.next(w1);
      fixture.detectChanges();
      const callsAfterFirst = setWalletSpy.mock.calls.length;
      const w2 = wallet({ ordinalsAddress: 'addr-2', paymentAddress: 'pay-2' });
      wallets.connectedWalletSubject.next(w2);
      fixture.detectChanges();
      expect(setWalletSpy.mock.calls.length).toBe(callsAfterFirst + 1);
    });

    it('MATRIX-A9(B): disconnect returns to idle state', async () => {
      await connect();
      emit({ state: 'ready' });
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('[data-testid="ready"]')).toBeTruthy();
      wallets.connectedWalletSubject.next(null);
      await settle();
      expect(el.querySelector('[data-testid="mint-cta"]')).toBeTruthy();
      expect(el.querySelector('[data-testid="ready"]')).toBeNull();
    });
  });

  describe('MATRIX-B. fee-rate-driven viability', () => {
    it('MATRIX-B5(O): fee-rate validator accepts 0.1 sat/vB (Bitcoin Core relay floor)', () => {
      component.cfeeRate.setValue(0.1);
      expect(component.cfeeRate.valid).toBe(true);
    });

    it('MATRIX-B6(O): fee-rate validator rejects 0.05 sat/vB (below relay floor)', () => {
      component.cfeeRate.setValue(0.05);
      expect(component.cfeeRate.valid).toBe(false);
      expect(component.cfeeRate.hasError('min')).toBe(true);
    });

    it('MATRIX-B14(B): recommendedFundingSats delegates to the SDK helper for every fee tier', () => {
      for (const rate of [1, 5, 50, 100]) {
        component.cfeeRate.setValue(rate);
        void component.recommendedFundingSats;
        expect(calcSpy).toHaveBeenLastCalledWith(rate);
      }
    });
  });

  describe('MATRIX-D. bucket-driven UI', () => {
    const big = (v: number) => utxo({ txid: String(v).repeat(64).slice(0, 64), value: v });

    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    // The recommendation is the SMALLEST covering coin, so a short list cut from
    // the top drops it; every covering coin is a row (audit F1).
    it('MATRIX-D15(B): every covering coin is a viable row, however many there are', async () => {
      await fund(Array.from({ length: 25 }, (_, i) => ({ u: big(50_000 + i), scan: { kind: 'scanned-clean' } as UtxoScanState })));
      let captured: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (captured = rs)).unsubscribe();
      expect(captured!.length).toBe(25);
      expect(captured!.every((r) => r.available)).toBe(true);
    });

    it('MATRIX-D16(B): viable rows sorted strictly descending by UTXO value', async () => {
      await fund([
        { u: big(10_000), scan: { kind: 'scanned-clean' } },
        { u: big(50_000), scan: { kind: 'scanned-clean' } },
        { u: big(30_000), scan: { kind: 'scanned-clean' } },
      ]);
      let captured: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (captured = rs)).unsubscribe();
      const values = captured!.map((r) => r.paymentOutput.value);
      expect(values).toEqual([50_000, 30_000, 10_000]);
    });
  });

  describe('MATRIX-E. expert-panel visibility (THE 2026-06-12 regression group)', () => {
    const big = (v: number) => utxo({ txid: String(v).repeat(64).slice(0, 64), value: v });

    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    it('MATRIX-E1(B): expert panel renders when viableRows > 0 AND a row is selected (baseline)', async () => {
      const u1 = big(50_000);
      await fund([{ u: u1, scan: { kind: 'scanned-clean' } }]);
      let rows: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (rows = rs)).unsubscribe();
      expect(rows!.length).toBeGreaterThan(0);
      component.selectPaymentOutput({ paymentOutput: u1, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
      await settle();
      expect(component.selectedPaymentOutput).toBeDefined();
    });

    it('MATRIX-E2(B): **THE REGRESSION** — assets-only scenario must still expose the picker (viable rows > 0 even if no selection)', async () => {
      const assetsScan: UtxoScanState = { kind: 'scanned-with-assets', content: { outpoint: 'x:0', inscriptionIds: ['i'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } };
      await fund([{ u: big(50_000), scan: assetsScan }]);
      let rows: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (rows = rs)).unsubscribe();
      expect(rows!.length).toBeGreaterThan(0);
      expect(component.selectedPaymentOutput).toBeUndefined();
    });

    it('MATRIX-E3(B): expert panel hidden when there are no viable rows', async () => {
      await connect();
      cat21.utxos = [];
      await orchestrator.refreshUtxos();
      await settle();
      scanner.setStates([]);
      let rows: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (rows = rs)).unsubscribe();
      expect(rows!.length).toBe(0);
    });

    it('MATRIX-E11(B): mint button disabled when there is no row selection', async () => {
      const assetsScan: UtxoScanState = { kind: 'scanned-with-assets', content: { outpoint: 'a:0', inscriptionIds: ['i'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } };
      await fund([{ u: big(50_000), scan: assetsScan }]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(component.form.invalid || !component.selectedPaymentOutput).toBe(true);
    });

    it('MATRIX-E12(B): mint button re-enables after the user explicitly picks an assets row ("Use anyway")', async () => {
      const u1 = big(50_000);
      const assetsScan: UtxoScanState = { kind: 'scanned-with-assets', content: { outpoint: `${u1.txid}:0`, inscriptionIds: ['i'], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } };
      await fund([{ u: u1, scan: assetsScan }]);
      expect(component.selectedPaymentOutput).toBeUndefined();
      component.selectPaymentOutput({ paymentOutput: u1, simulation: simulation(), available: true, scan: assetsScan, bucket: 'assets' });
      await settle();
      expect(component.selectedPaymentOutput).toBeDefined();
      expect(component.selectedPaymentOutput!.bucket).toBe('assets');
    });
  });

  describe('MATRIX-I. edge cases', () => {
  });

  // -------------------------------------------------------------------
  // N. per-coin fee column (FAMILY_UX three-state). Reads the SDK's shared
  //    candidateFees (keyed by outpoint), injected via emit.
  // -------------------------------------------------------------------

  describe('N. per-coin fee column', () => {
    const big = (v: number) => utxo({ txid: String(v).repeat(64).slice(0, 64), value: v });
    const row = (u: TxnOutput): ViableSimulation =>
      ({ paymentOutput: u, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
    const feeRow = (u: TxnOutput, over: Partial<{ finalFeeSats: number | null; vsize: number | null; absorbedSubDustSats: number | null }> = {}) =>
      ({ txid: u.txid, vout: u.vout, finalFeeSats: 200, vsize: 150, absorbedSubDustSats: 0, ...over });
    type Fees = MintSnapshot['candidateFees'];

    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    it('N5: candidateFee joins the shared row by outpoint (not by index/order)', () => {
      const a = big(50_000);
      const b = big(30_000);
      emit({ candidateFees: [feeRow(b, { finalFeeSats: 900 }), feeRow(a, { finalFeeSats: 300 })] as Fees });
      expect(component.candidateFee(row(a))?.finalFeeSats).toBe(300);
      expect(component.candidateFee(row(b))?.finalFeeSats).toBe(900);
    });

  });

  // -------------------------------------------------------------------
  // P. show-the-row (FAMILY_UX): an insufficient coin is SHOWN (available:false),
  //    not filtered out, and is unpickable.
  // -------------------------------------------------------------------

  describe('P. show-the-row (unavailable coins)', () => {
    const big = (v: number) => utxo({ txid: String(v).repeat(64).slice(0, 64), value: v });

    beforeEach(async () => { await connect(); component.setFeeRate(5); });

    it('P1: the insufficient coin is SHOWN as available:false, not filtered out', async () => {
      const covering = big(80_000);
      const small = big(500);
      await fund([
        { u: covering, scan: { kind: 'scanned-clean' } },
        { u: small, scan: { kind: 'not-scanned' } },
      ]);
      let captured: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (captured = rs)).unsubscribe();
      expect(captured!.map((r) => r.paymentOutput.value).sort((a, b) => a - b)).toEqual([500, 80_000]);
      const smallRow = captured!.find((r) => r.paymentOutput.txid === small.txid)!;
      const coveringRow = captured!.find((r) => r.paymentOutput.txid === covering.txid)!;
      expect(smallRow.available).toBe(false);
      expect(smallRow.simulation).toBeNull();
      expect(coveringRow.available).toBe(true);
    });

    it('P2: selectPaymentOutput REFUSES an unavailable row (handler is the authority)', async () => {
      const small = big(500);
      await fund([{ u: big(80_000), scan: { kind: 'scanned-clean' } }, { u: small, scan: { kind: 'not-scanned' } }]);
      const unavailableRow: ViableSimulation = { paymentOutput: small, simulation: null, available: false, scan: { kind: 'not-scanned' }, bucket: 'unscanned' };
      component.selectPaymentOutput(unavailableRow);
      await settle();
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(orchestrator.getSnapshot().selectedUtxo).toBeNull();
    });

    it('P4: the unavailable tail is capped at 3 (a wallet of dust is not a wall)', async () => {
      const covering = big(80_000);
      const dust = Array.from({ length: 7 }, (_, i) => big(300 + i));
      await fund([
        { u: covering, scan: { kind: 'scanned-clean' } },
        ...dust.map((d) => ({ u: d, scan: { kind: 'not-scanned' } as UtxoScanState })),
      ]);
      let captured: ViableSimulation[] | undefined;
      component.paymentOutputs$.subscribe((rs) => (captured = rs)).unsubscribe();
      const shownUnavailable = captured!.filter((r) => !r.available);
      expect(shownUnavailable.length).toBe(3);
      expect(captured!.filter((r) => r.available).length).toBe(1);
      expect(shownUnavailable.map((r) => r.paymentOutput.value).sort((a, b) => b - a)).toEqual([306, 305, 304]);
      expect(component.totalCoinCount()).toBe(8);
      expect(captured!.length).toBe(4);
    });

    it('P3: a pick the SDK drops as below-requirement clears the local display without a consumer-side re-drive', async () => {
      const setSelSpy = jest.spyOn(orchestrator, 'setSelectedUtxo');
      const chosen = big(80_000);
      await fund([{ u: chosen, scan: { kind: 'scanned-clean' } }]);
      component.selectPaymentOutput({ paymentOutput: chosen, simulation: simulation(), available: true, scan: { kind: 'scanned-clean' }, bucket: 'clean' });
      await settle();
      expect(component.selectedPaymentOutput).toBeDefined();
      expect(setSelSpy).toHaveBeenCalledTimes(1);
      // Raise the rate so the coin no longer covers: the SDK drops the pick.
      component.setFeeRate(1000);
      await settle();
      scanner.setStates([[outpoint(chosen), { kind: 'scanned-clean' }]]);
      component.paymentOutputs$.subscribe().unsubscribe();
      fixture.detectChanges();
      expect(component.selectedPaymentOutput).toBeUndefined();
      expect(setSelSpy).toHaveBeenCalledTimes(1);
    });
  });
});

// ---------------------------------------------------------------------------
// wallet-ux-round3 §7.3 / §7.8: the single-address custody caveat, asserted
// against the REAL production template (read live from the .html).
// ---------------------------------------------------------------------------

@Pipe({ name: 'relativeUrl' })
class RelativeUrlStubPipe implements PipeTransform {
  transform(value: unknown): unknown { return value; }
}

describe('Cat21MintComponent — single-address custody caveat, REAL template (wallet-ux-round3)', () => {
  const REAL_TEMPLATE = fs.readFileSync(path.join(__dirname, 'cat21-mint.component.html'), 'utf8');

  let orchestrator: Cat21MintOrchestrator;
  let scanner: ScannerStub;
  let wallets: WalletServiceStub;
  let stateSvc: StateServiceStub;
  let cat21: Cat21ServiceStub;
  let fixture: ComponentFixture<Cat21MintComponent>;
  let component: Cat21MintComponent;

  function emit(over: Partial<MintSnapshot>): void {
    (component as unknown as { snap: WritableSignal<MintSnapshot> }).snap.set({ ...orchestrator.getSnapshot(), ...over });
    (component as unknown as { simulationsSubject: BehaviorSubject<MintSnapshot['simulations']> })
      .simulationsSubject.next(over.simulations ?? orchestrator.getSnapshot().simulations);
    fixture.detectChanges();
  }

  function viable(over: Partial<ViableSimulation> = {}): ViableSimulation {
    return {
      paymentOutput: utxo(), simulation: simulation(), available: true,
      scan: { kind: 'scanned-clean' } as UtxoScanState, bucket: 'clean', ...over,
    } as ViableSimulation;
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); }
    fixture.detectChanges();
  }

  /** Connect `w` and let the async setWallet settle so the picker (ready state) renders. */
  async function connectReal(w: WalletInfo): Promise<void> {
    wallets.connectedWalletSubject.next(w);
    await settle();
  }

  async function configureReal(): Promise<void> {
    try { localStorage.clear(); } catch { /* jsdom */ }
    scanner = new ScannerStub();
    wallets = new WalletServiceStub();
    stateSvc = new StateServiceStub();
    cat21 = new Cat21ServiceStub();
    await TestBed.configureTestingModule({
      declarations: [Cat21MintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent],
      imports: [...ORDPOOL_FORMAT_PIPES, CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        { provide: Cat21Service, useValue: cat21 },
        { provide: bitcoinNetwork, useValue: 'mainnet' },
        { provide: UtxoContentScanner, useValue: scanner },
        { provide: WalletService, useValue: wallets },
        { provide: StateService, useValue: stateSvc },
        { provide: Cat21ApiService, useValue: new Cat21ApiServiceStub() },
        { provide: SeoService, useValue: new SeoServiceStub() },
        { provide: cat21Config, useValue: { mempoolApiUrl: 'http://m', cat21ApiUrl: 'http://c', ordApiUrl: 'http://o', cat21OrdApiUrl: 'http://co' } },
      ],
    })
      .overrideComponent(Cat21MintComponent, { set: { template: REAL_TEMPLATE } })
      .compileComponents();
    fixture = TestBed.createComponent(Cat21MintComponent);
    component = fixture.componentInstance;
    orchestrator = (component as unknown as { orchestrator: Cat21MintOrchestrator }).orchestrator;
    jest.spyOn(orchestrator, 'mint').mockResolvedValue({ txId: 't'.repeat(64) } as Awaited<ReturnType<Cat21MintOrchestrator['mint']>>);
    wallets.connectedWalletSubject.next(null);
    fixture.detectChanges();
  }

  beforeEach(configureReal);

  const singleAddr = (): WalletInfo => wallet({ type: KnownOrdinalWalletType.unisat, ordinalsAddress: 'bc1p-same', paymentAddress: 'bc1p-same' });
  const dualAddr = (): WalletInfo => wallet({ ordinalsAddress: 'bc1p-ord', paymentAddress: '3-pay' });
  const q = (sel: string): Element | null => (fixture.nativeElement as HTMLElement).querySelector(sel);

  /** Show `row` in the picker and pick it, the way a click on its Use button does. */
  function pickRow(row: ViableSimulation): void {
    scanner.setStates([[outpoint(row.paymentOutput), row.scan]]);
    emit({ simulations: [{ utxo: row.paymentOutput, simulation: row.simulation, insufficient: false }] });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.selectPaymentOutput(row);
    fixture.detectChanges();
  }

  // A pick set aside for want of a scan answer (DroppedSelection.reason) is
  // worded by the SDK's droppedPickLine, never by a sentence of the page's own.
  it.each([
    ['not-scanned', 'What the coin you picked holds has not been checked yet, so it was replaced.'],
    ['scan-failed', 'The coin you picked could not be checked just now, so your pick was set aside. Pick it again in a moment.'],
  ] as const)('a pick dropped as %s shows the SDK sentence', async (reason, sentence) => {
    await connectReal(dualAddr());
    emit({ droppedSelection: { txid: 'a'.repeat(64), vout: 0, reason } });
    const line = q('[data-testid="funding-dropped-selection"]');
    expect(line?.getAttribute('data-reason')).toBe(reason);
    expect((line?.textContent ?? '').replace(/\s+/g, ' ')).toContain(sentence);
    expect(line?.textContent ?? '').not.toContain('can no longer be spent as picked');
  });

  it('renders the single-address note for a single-address wallet even with a LARGE CLEAN coin selected (info beside the mint button, not gated on coin)', () => {
    wallets.connectedWalletSubject.next(singleAddr());
    pickRow(viable({ paymentOutput: utxo({ value: 50_000 }), bucket: 'clean' }));
    const note = q('[data-testid="single-address-note"]');
    expect(note).toBeTruthy();
    // One muted line: the caveat's first sentence; the rest behind "Why?",
    // and the two together are the SDK text unchanged.
    const first = (note!.querySelector('[data-testid="caveat-first"]')?.textContent ?? '').trim();
    const rest = (note!.querySelector('details [data-testid="caveat-rest"]')?.textContent ?? '').trim();
    expect(first).toBe('Your UniSat wallet keeps your coins and your cats at one address.');
    expect(`${first} ${rest}`).toBe(singleAddressCaveat('cats', 'UniSat'));
    expect(note!.querySelector('details summary')?.textContent).toBe('Why?');
    // A clean coin's card carries no "Not scanned" note.
    expect(component.coinCard(viable({ paymentOutput: utxo({ value: 50_000 }), bucket: 'clean' }), null).statusNotes).toEqual([]);
  });

  // The disabled button states its reason while the content scan runs (audit
  // F4; money path: nothing covers or still scanning -> disabled, with why).
  it('names the scanning reason beside the disabled Mint button, and drops it once a verdict lands', async () => {
    await connectReal(dualAddr());
    emit({ state: 'ready', resolvedFundingStatus: 'scanning' });
    expect((q('[data-testid="funding-scanning-reason"]')?.textContent ?? '').replace(/\s+/g, ' ').trim())
      .toBe('Checking your coins…');
    emit({ state: 'ready', resolvedFundingStatus: 'ready' });
    expect(q('[data-testid="funding-scanning-reason"]')).toBeNull();
  });

  // The button needs every request confirmed (MintSnapshot.assetConsentGiven),
  // also when a snapshot resolves a coin while a request is still open: the
  // page never lets a resolved status stand in for the confirmation.
  it('the mint button stays off while a request is unconfirmed, also beside a resolved coin, and comes on once it is confirmed', async () => {
    await connectReal(dualAddr());
    const request = assetConsentRequest({ network: Network.Regtest, action: 'mint', role: 'funding', outpoint: 'a'.repeat(64) + ':0', reason: 'funding-sat-unconfirmed', items: [], unchecked: { destinations: [{ kind: 'fee', vout: null, script: null, address: null }], known: [] }, moreRareSats: null, reinscription: null });
    const button = (): HTMLButtonElement => (fixture.nativeElement as HTMLElement).querySelector('[data-testid="mint-cat-button"]') as HTMLButtonElement;
    // emit rebases on the orchestrator's own snapshot, so every emit carries the whole resolved state.
    const resolvedWith = (given: boolean): void => emit({ resolvedFundingStatus: 'ready', resolvedFundingUtxo: annotatedCoin(utxo({ value: 50_000 }), 'clean'), previewUpToDate: true, assetConsentRequests: [request], assetConsentGiven: given });
    resolvedWith(false);
    fixture.detectChanges();
    expect(component.hasFundingSource()).toBe(true);
    expect(component.form.invalid).toBe(false);
    expect(button().disabled).toBe(true);
    resolvedWith(true);
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
  });

  it('does NOT render the single-address note for a dual-address wallet', () => {
    wallets.connectedWalletSubject.next(dualAddr());
    pickRow(viable({ paymentOutput: utxo({ value: 3_000 }), bucket: 'unscanned', scan: { kind: 'not-scanned' } as UtxoScanState }));
    expect(q('[data-testid="single-address-note"]')).toBeNull();
  });

  it('a small coin not checked yet says so on its card, beside the single-address note', async () => {
    // Real IO: load the coin so the pick sticks (selectPaymentOutput's real
    // setSelectedUtxo keeps a coin the orchestrator actually holds). The
    // single-address wallet uses a VALID taproot address for both roles, so
    // the real simulator can build from it (fake 'bc1p-same' cannot).
    const singleReal = wallet({ type: KnownOrdinalWalletType.unisat, ordinalsAddress: ORDINALS_ADDRESS, paymentAddress: ORDINALS_ADDRESS, paymentPublicKey: hex.encode(ORDINALS_PUB) });
    const u = utxo({ value: 9_000 });
    cat21.utxos = [u];
    await connectReal(singleReal);
    component.setFeeRate(1);
    await settle();
    scanner.setStates([[outpoint(u), { kind: 'not-scanned' } as UtxoScanState]]);
    component.paymentOutputs$.subscribe().unsubscribe();
    fixture.detectChanges();
    component.selectPaymentOutput(viable({ paymentOutput: u, bucket: 'unscanned', scan: { kind: 'not-scanned' } as UtxoScanState }));
    component.openCoinList();
    await settle();
    expect(textOf(q('[data-testid="utxo-status-note"]'))).toBe('Not scanned');
    expect(q('[data-testid="single-address-note"]')).toBeTruthy();
  });

  it('names the folded sub-dust change in the card\'s fee line, beside the recommended badge, on the real template', async () => {
    await connectReal(dualAddr());
    const u = utxo({ value: 50_000 });
    scanner.setStates([[outpoint(u), { kind: 'scanned-clean' } as UtxoScanState]]);
    emit({
      simulations: [{ utxo: u, simulation: simulation(), insufficient: false }],
      candidateFees: [{ txid: u.txid, vout: u.vout, finalFeeSats: 1_400, vsize: 150, absorbedSubDustSats: 1_200 }] as MintSnapshot['candidateFees'],
      fundingRecommendation: { status: 'auto', recommended: annotatedCoin(u), candidates: [annotatedCoin(u)] },
    });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.openCoinList();
    fixture.detectChanges();
    expect(textOf(q('[data-testid="utxo-row-fee"]'))).toBe('Fee 1 400 sats, including 1 200 sats of change too small to send back');
    expect(q('[data-testid="utxo-recommended"]')).toBeTruthy();
  });

  it('names no folded change for a coin that emits change (absorbedSubDustSats 0)', async () => {
    await connectReal(dualAddr());
    const u = utxo({ value: 50_000 });
    scanner.setStates([[outpoint(u), { kind: 'scanned-clean' } as UtxoScanState]]);
    emit({
      simulations: [{ utxo: u, simulation: simulation(), insufficient: false }],
      candidateFees: [{ txid: u.txid, vout: u.vout, finalFeeSats: 200, vsize: 150, absorbedSubDustSats: 0 }] as MintSnapshot['candidateFees'],
      fundingRecommendation: { status: 'auto', recommended: annotatedCoin(u), candidates: [annotatedCoin(u)] },
    });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.openCoinList();
    fixture.detectChanges();
    expect(textOf(q('[data-testid="utxo-row-fee"]'))).toBe('Fee 200 sats');
  });

  // A status without the counts (an indexer that answers {}) shows no
  // footnote and throws nothing; with both it groups them the family's way.
  it('the cat-count footnote needs both numbers, and groups them with formatSats', () => {
    const redraw = (): void => {
      (component as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
      fixture.detectChanges();
    };
    component.mintStatus$ = of({} as never);
    expect(redraw).not.toThrow();
    expect(fixture.nativeElement.querySelector('[data-testid="mint-footnote"]')).toBeNull();
    for (const proofOfCatWork of [NaN, null, 0.5, '468395802']) {
      component.mintStatus$ = of({ totalCats: 63_757, proofOfCatWork } as never);
      expect(redraw).not.toThrow();
      expect(fixture.nativeElement.querySelector('[data-testid="mint-footnote"]')).toBeNull();
    }
    component.mintStatus$ = of({ totalCats: 63_757, proofOfCatWork: 468_395_802 } as never);
    redraw();
    expect(textOf(fixture.nativeElement.querySelector('[data-testid="mint-footnote"]'))).toBe('63 757 cats revealed so far, 468 395 802 sats of proof of cat work. Every cat lives at cat21.space.');
    (TestBed.inject(StateService) as unknown as { conversions$: BehaviorSubject<unknown> }).conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
    redraw();
    expect(textOf(fixture.nativeElement.querySelector('[data-testid="mint-footnote"]'))).toBe('63 757 cats revealed so far, 468 395 802 sats ($234,197.90) of proof of cat work. Every cat lives at cat21.space.');
  });

  // The seed never lands under the cursor (cat21.space saw "100" become
  // "5100" sat/vB when the first recommendation arrived mid-typing).
  const feeInput = (): HTMLInputElement => {
    const el = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="cat21-fee-rate"]');
    if (!(el instanceof HTMLInputElement)) { throw new Error('fee field not rendered'); }
    return el;
  };

  it('the fee seed: a recommendation arriving while the field has focus waits, and seeds on blur', () => {
    feeInput().dispatchEvent(new Event('focus'));
    stateSvc.recommendedFeesSubject.next(fees({ fastestFee: 7, hourFee: 2 }));
    expect(component.cfeeRate.value).not.toBe(7);
    feeInput().dispatchEvent(new Event('blur'));
    expect(component.cfeeRate.value).toBe(7);
    expect(component.feeRateDisplay).toBe('7');
  });

  it('the fee seed: a rate typed while the recommendation arrives stays as typed, also after blur', () => {
    const input = feeInput();
    input.dispatchEvent(new Event('focus'));
    input.value = '100';
    input.dispatchEvent(new Event('input'));
    stateSvc.recommendedFeesSubject.next(fees({ fastestFee: 7, hourFee: 2 }));
    input.dispatchEvent(new Event('blur'));
    expect(component.cfeeRate.value).toBe(100);
    expect(component.feeRateDisplay).toBe('100');
  });

  // SEAM (load-bearing): the leftover row reads the orchestrator snapshot's
  // resolvedAbsorbedSubDustSats, the SDK's figure for the coin being spent.
  // The candidate-fee row here carries a different number on purpose, so the
  // row proves which field it renders.
  it('the leftover row shows the snapshot\'s resolvedAbsorbedSubDustSats', async () => {
    await connectReal(dualAddr());
    const coin = utxo({ txid: 'e'.repeat(64), value: 50_000 });
    scanner.setStates([[outpoint(coin), { kind: 'scanned-clean' } as UtxoScanState]]);
    emit({
      feeRate: 5,
      simulations: [{ utxo: coin, simulation: simulation({ changeAmount: 0n }), insufficient: false }],
      candidateFees: [{ txid: coin.txid, vout: coin.vout, finalFeeSats: 954, vsize: 150, absorbedSubDustSats: 7 }] as MintSnapshot['candidateFees'],
      fundingRecommendation: { status: 'auto', recommended: annotatedCoin(coin), candidates: [annotatedCoin(coin)] },
      resolvedFundingUtxo: annotatedCoin(coin),
      resolvedAbsorbedSubDustSats: 321,
    });
    (component as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
    fixture.detectChanges();
    ((fixture.nativeElement as HTMLElement).querySelector('[data-testid="mint-cost-details"]') as HTMLDetailsElement).open = true;
    fixture.detectChanges();
    const row = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="mint-leftover"]');
    expect(Array.from(row?.children ?? []).slice(0, 2).map((c) => textOf(c))).toEqual([LEDGER_LABELS.leftoverToMiners, '321 sats']);
  });

  // FORM-CONCEPT: a "Change back to you 0 sat" row is never rendered. The row
  // shows when change comes back, and only then.
  it('Details shows the change row only when change comes back', async () => {
    await connectReal(dualAddr());
    const coin = utxo({ txid: 'd'.repeat(64), value: 50_000 });
    scanner.setStates([[outpoint(coin), { kind: 'scanned-clean' } as UtxoScanState]]);
    const labels = (changeAmount: bigint): string[] => {
      emit({
        feeRate: 5,
        simulations: [{ utxo: coin, simulation: simulation({ changeAmount }), insufficient: false }],
        fundingRecommendation: { status: 'auto', recommended: annotatedCoin(coin), candidates: [annotatedCoin(coin)] },
        resolvedFundingUtxo: annotatedCoin(coin),
      });
      (component as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
      fixture.detectChanges();
      const details = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="mint-cost-details"]') as HTMLDetailsElement;
      details.open = true;
      fixture.detectChanges();
      return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.mint-ledger > .mint-ledger-row > span:first-child')).map((c) => textOf(c));
    };
    expect(labels(49_254n)).toContain(LEDGER_LABELS.change);
    expect(labels(0n)).not.toContain(LEDGER_LABELS.change);
  });

  // SEAM (load-bearing, do not delete as redundant): the SDK's coinCardView
  // owns every string of a coin card; only this page can prove it passes the
  // right coin, fee row, recommendation and pick into it and renders the view
  // verbatim. The expected card is coinCardView called here, independently,
  // with the inputs the test set up.
  it('SEAM: a card shows exactly coinCardView(...) for a coin with assets and for one too small', async () => {
    await connectReal(dualAddr());
    const inscriptionId = `${'c'.repeat(64)}i0`;
    const inscribed = utxo({ txid: 'a'.repeat(64), value: 50_000 });
    const small = utxo({ txid: 'b'.repeat(64), value: 500 });
    const content = { outpoint: outpoint(inscribed), inscriptionIds: [inscriptionId], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
    scanner.setStates([
      [outpoint(inscribed), { kind: 'scanned-with-assets', content } as UtxoScanState],
      [outpoint(small), { kind: 'scanned-clean' } as UtxoScanState],
    ]);
    const fee = { txid: inscribed.txid, vout: inscribed.vout, finalFeeSats: 954, vsize: 150, absorbedSubDustSats: 0 };
    emit({
      feeRate: 5,
      simulations: [
        { utxo: inscribed, simulation: simulation(), insufficient: false },
        { utxo: small, simulation: null, insufficient: true },
      ],
      candidateFees: [fee] as MintSnapshot['candidateFees'],
      fundingRecommendation: { status: 'asset-notice', recommended: annotatedCoin(inscribed, 'assets'), candidates: [annotatedCoin(inscribed, 'assets')] },
      resolvedFundingUtxo: annotatedCoin(inscribed, 'assets'),
    });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.openCoinList();
    fixture.detectChanges();

    const recommendation = { status: 'asset-notice' as const, recommended: inscribed };
    const expected = [
      coinCardView(
        { txid: inscribed.txid, vout: inscribed.vout, value: inscribed.value, bucket: 'assets', assets: { inscriptionIds: [inscriptionId], runeBalances: null, runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false }, status: { confirmed: true } },
        { feeRate: 5, recommendation, pickedOutpoint: outpoint(inscribed), fee, runeEtchingTxid: () => null, fiat: null },
      ),
      coinCardView(
        { txid: small.txid, vout: small.vout, value: small.value, bucket: 'clean', status: { confirmed: true } },
        { feeRate: 5, recommendation, pickedOutpoint: outpoint(inscribed), fee: { txid: small.txid, vout: small.vout, finalFeeSats: null, vsize: null, absorbedSubDustSats: null }, fiat: null },
      ),
    ];
    // An identifier is not a number: it sits on an ordinary space, so a narrow card can break before it.
    expect(expected[0].contentLines[0].text).toBe(`Inscription ${shortenIdentifier(inscriptionId)}`);
    expect((expected[1].disabledReason ?? '').replace(/\s+/g, ' ')).toBe('Can’t be picked: too small at 5 sat/vB.');

    const cards = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="utxo-row"]'));
    expect(cards.length).toBe(2);
    cards.forEach((card, i) => {
      const view = expected[i];
      // textOf collapses every space, the SDK's U+00A0 included.
      const t = (v: string | null): string => (v ?? '').replace(/\s+/g, ' ').trim();
      const one = (sel: string): string => textOf(card.querySelector(sel));
      expect(one('[data-testid="utxo-row-amount"]')).toBe(t(view.amountLabel));
      expect(one('.mint-coin-tag')).toBe(t(view.badge));
      expect(one('[data-testid="utxo-row-fee"]')).toBe(t(view.feeLine));
      expect(one('[data-testid="utxo-row-outpoint"]')).toBe(t(view.outpointLine));
      expect(card.querySelector('[data-testid="utxo-row-outpoint"]')?.getAttribute('title')).toBe(view.outpointTitle);
      const lines = Array.from(card.querySelectorAll('[data-testid="utxo-row-assets"] > a, [data-testid="utxo-row-assets"] > span, [data-testid="utxo-row-content"] > a, [data-testid="utxo-row-content"] > span'));
      expect(lines.map((l) => textOf(l))).toEqual(view.contentLines.map((l) => t(l.text)));
      expect(lines.map((l) => l.getAttribute('href'))).toEqual(view.contentLines.map((l) => l.href));
      expect(one('[data-testid="utxo-cant-fund"]')).toBe(t(view.disabledReason));
      expect(Array.from(card.querySelectorAll('[data-testid="utxo-status-note"]')).map((l) => textOf(l))).toEqual(view.statusNotes.map(t));
      const radio = card.querySelector('[data-testid="utxo-row-pick"]') as HTMLInputElement;
      expect(radio.checked).toBe(view.picked);
      expect(radio.disabled).toBe(view.disabledReason !== null);
    });
  });

  // A rune line says how much of that rune sits on this coin: the scan's
  // balance reaches the SDK card (divisibility 2: 12345 base units).
  it('a coin carrying a rune names the rune with its amount on that coin', async () => {
    await connectReal(dualAddr());
    const coin = utxo({ txid: 'd'.repeat(64), value: 50_000 });
    const runes = { 'UNCOMMON•GOODS': { amount: 12345, divisibility: 2, symbol: '⧉' } };
    scanner.setStates([[outpoint(coin), { kind: 'scanned-with-assets', content: { outpoint: outpoint(coin), inscriptionIds: [], runes, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } as UtxoScanState]]);
    emit({
      simulations: [{ utxo: coin, simulation: simulation(), insufficient: false }],
      fundingRecommendation: { status: 'asset-notice', recommended: annotatedCoin(coin, 'assets'), candidates: [annotatedCoin(coin, 'assets')] },
      resolvedFundingUtxo: annotatedCoin(coin, 'assets'),
    });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.openCoinList();
    fixture.detectChanges();
    const [line] = coinAssetLines({
      inscriptionIds: [], runeNames: ['UNCOMMON•GOODS'], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
      runeBalances: { 'UNCOMMON•GOODS': { amount: '12345', divisibility: 2, symbol: '⧉' } },
    });
    expect(line.text.replace(/\s+/g, ' ')).toBe('Rune UNCOMMON•GOODS 123.45 ⧉');
    expect(textOf(q('[data-testid="utxo-row-assets"]'))).toBe(line.text.replace(/\s+/g, ' '));
  });

  it('"Change" opens and closes the coin list and keeps its name; choosing a coin closes it', async () => {
    await connectReal(dualAddr());
    const a = utxo({ txid: 'a'.repeat(64), value: 50_000 });
    const b = utxo({ txid: 'b'.repeat(64), value: 60_000 });
    scanner.setStates([[outpoint(a), { kind: 'scanned-clean' } as UtxoScanState], [outpoint(b), { kind: 'scanned-clean' } as UtxoScanState]]);
    emit({
      simulations: [{ utxo: a, simulation: simulation(), insufficient: false }, { utxo: b, simulation: simulation(), insufficient: false }],
      fundingRecommendation: { status: 'auto', recommended: annotatedCoin(a), candidates: [annotatedCoin(a), annotatedCoin(b)] },
      resolvedFundingUtxo: annotatedCoin(a),
    });
    component.paymentOutputs$.subscribe().unsubscribe();
    fixture.detectChanges();
    const toggle = (): HTMLButtonElement => q('[data-testid="coin-list-toggle"]') as HTMLButtonElement;
    expect(textOf(toggle())).toBe('Change');
    expect(q('[data-testid="coin-list"]')).toBeNull();

    toggle().click();
    fixture.detectChanges();
    expect(q('[data-testid="coin-list"]')).toBeTruthy();
    expect(textOf(toggle())).toBe('Change');

    toggle().click();
    fixture.detectChanges();
    expect(q('[data-testid="coin-list"]')).toBeNull();

    toggle().click();
    fixture.detectChanges();
    const radios = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('[data-testid="utxo-row-pick"]'));
    expect(component.coinListOpen()).toBe(true);
    radios[1].click();
    fixture.detectChanges();
    // Closed by the choice itself, not by the list emptying out.
    expect(component.coinListOpen()).toBe(false);
  });

  it('renders an insufficient coin as a dimmed "too small at this rate" card whose radio is disabled (real template)', async () => {
    await connectReal(dualAddr());
    const small = utxo({ txid: 's'.repeat(64), value: 500 });
    scanner.setStates([[outpoint(small), { kind: 'not-scanned' } as UtxoScanState]]);
    emit({ simulations: [{ utxo: small, simulation: null, insufficient: true }] });
    component.paymentOutputs$.subscribe().unsubscribe();
    component.openCoinList();
    fixture.detectChanges();
    const cantFund = q('[data-testid="utxo-cant-fund"]');
    expect(textOf(cantFund)).toMatch(/^Can’t be picked: /);
    expect(q('[data-testid="utxo-row"].mint-coin-off')).toBeTruthy();
    // Not pickable: its radio is disabled, and selectPaymentOutput refuses it too.
    const radio = q('[data-testid="utxo-row"].mint-coin-off [data-testid="utxo-row-pick"]');
    expect(radio instanceof HTMLInputElement && radio.disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Contrast of the unavailable-row label, MEASURED, not inferred.
// ---------------------------------------------------------------------------

describe('unavailable-row label contrast (WCAG AA, small text)', () => {
  const srgbToLin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const relLum = ([r, g, b]: number[]): number => 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b);
  const contrast = (a: number[], b: number[]): number => {
    const la = relLum(a), lb = relLum(b), hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  };
  const hexToRgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const over = (fg: number[], bg: number[], alpha: number): number[] => fg.map((c, i) => Math.round(alpha * c + (1 - alpha) * bg[i]));

  // The reason line is --transparent-fg (white at 0xbb) on the card's --box-bg;
  // the whole card is dimmed over the page background (styles.scss).
  const TEXT_MUTED_ALPHA = 0xbb / 255;
  const PANEL_BG = '#171c2a';
  const PAGE_BG = '#1d1f31';

  it('the dimmed "Too small at N sat/vB" reason line clears 4.5:1', () => {
    const scss = fs.readFileSync(path.join(__dirname, '..', 'calm-form.scss'), 'utf8');
    const m = scss.match(/\.mint-coin-off\s*\{[^}]*opacity:\s*([\d.]+)/);
    expect(m).toBeTruthy();
    const opacity = parseFloat(m![1]);
    const textOnCard = over([255, 255, 255], hexToRgb(PANEL_BG), TEXT_MUTED_ALPHA);
    const effectiveText = over(textOnCard, hexToRgb(PAGE_BG), opacity);
    const effectiveBg = over(hexToRgb(PANEL_BG), hexToRgb(PAGE_BG), opacity);
    const ratio = contrast(effectiveText, effectiveBg);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});
