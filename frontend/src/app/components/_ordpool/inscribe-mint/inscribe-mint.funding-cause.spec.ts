/**
 * @test-kind unit
 * Real:   InscribeMintComponent with its production template; ordpool-sdk loaded for real and wired the way app.module.ts wires it (InscribeMintOrchestrator, UtxoContentScanner, Cat21Service, Cat21ApiService, WalletService, recommendFunding, expertRequiredCause)
 * Faked:  fetch: electrs /api/address/:a/utxo (electrsConfirmedUtxoFixture, ordpool-sdk/testing, captured), ord and cat21-ord /output (the SDK's inscribedOutputFixture / cleanOutputFixture, or HTTP 503 for a failed scan); WalletService storage (a persisted LAST_CONNECTED_WALLET); Leather's window.LeatherProvider signPsbt (the { result: { hex } } shape the SDK's Leather signer reads, signing with the harness key); StateService.recommendedFees$ (the websocket feed) -> recommendedFeesFixture (ordpool-sdk); the `fundingContentScan` port, in the unnamed-assets cases only, answering the bare 'has-assets' a ContentScanPort may return (ports.ts UtxoClassification) and the real scanner never does; mempool's SeoService and relativeUrl pipe (upstream, not read by the funding panel)
 * Proves: the expert-required warning says which of the SDK's three causes blocks the inscription while the CTA stays disabled; the recommended badge appears only for a recommendation the inscription may spend; on asset-notice, Inscribe has the wallet sign a commit funded by the recommended asset coin the notice names
 */
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import * as fs from 'fs';
import * as path from 'path';
import { BehaviorSubject, Observable, of, Subject } from 'rxjs';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';

import { namedAssetLines, ContentScanPort, WalletService, InscribePreview, singleAddressCaveat, TxnOutput, WalletInfo, shortenIdentifier, formatSatAmount, formatSats, LEDGER_LABELS, COST_LINE_LABELS, feeSatsAtRate, rareSatInSentence, rareSatGroupInSentence, keepNumbersOnOneLine, InscribeSnapshot, parseCatId, toScureNetwork, Cat21SdkConfig, Network, REPEAT_INSCRIBE } from 'ordpool-sdk';
/** cat21.space's page for a sat and for a cat, where the SDK's card and notice link them. */
const cat21SatUrl = (sat: number | string): string => `https://cat21.space/sat/${sat}`;
const cat21CatUrl = (catNumber: number): string => `https://cat21.space/cat/${catNumber}`;

import { fundingContentScan } from '@app/services/ordinals/sdk-tokens';
import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import { fiatOf } from '../calm-form';
import {
  CoinScan, electrsUtxo, FakeNetwork, HARNESS_CONFIG, HARNESS_NETWORK, inputOutpoint, installLeatherSigner, installRefusingCat21Wallet, oneAddressWallet, ordInscriptionAnswer, outpointOf, sdkProviders,
  separateAddressCat21Wallet, separateAddressLeatherWallet, separateAddressWallet, settle, textOf,
  leavingInscriptionFixture,
} from '../funding-panel.spec-harness';
import { InscribeMintComponent } from './inscribe-mint.component';
import { catOutputFixture, cleanOutputFixture, inscribedOutputFixture, notIndexedOutputFixture, rareSatOutputFixture, recommendedFeesFixture, runeOutputFixture } from 'ordpool-sdk/testing';
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';

/** mempool's router-prefix pipe; identity here, the funding panel only reads the link target. */
@Pipe({ name: 'relativeUrl' })
class RelativeUrlStubPipe implements PipeTransform {
  transform(url: string): string { return url; }
}

const INSCRIPTION_ID = 'c'.repeat(64) + 'i0';

/** The notice box as a reader sees it: the SDK's fundingNoticeView wording (HQ FORM-CONCEPT.md, the notice box). */
const LEAVE_SENTENCE = 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';
/** The warning's sentences for a coin still to be chosen, whose every asset the SDK followed through the build (ordpool-sdk `fundingNoticeView`, `landingFates`). */
const STAY_IF_PICKED = 'They stay yours when you pay with this coin.';
const LEAVE_IF_PICKED = 'When you pay with this coin, they leave your wallet and go to whoever this transaction pays or to the miners. You are asked to confirm that after you pick it.';
const SOME_LEAVE_IF_PICKED = 'When you pay with this coin, some of them leave your wallet and go to whoever this transaction pays or to the miners. The others stay yours. You are asked to confirm the ones that leave after you pick it.';
/** The notice's sentence for a coin whose every asset the SDK followed through the build: what it still names returns home (ordpool-sdk d7da4f37). */
const HOME_SENTENCE = 'They leave the coin and come back to you, so they stay yours.';
const UNKNOWN_SENTENCE = 'Whatever it carries leaves the coin and goes to whoever this transaction pays, back to you as change, or to the miners.';
const SEPARATE_LINE = 'Your wallet pays from a separate payment address.';
/** The SDK's userMessage and statement for a funding coin whose landing sat could not be read (ordpool-sdk 2a9bbf1). */
const UNCHECKED_LANDING_LEAD = 'The coin paying for this inscription could not be checked for what sits on the sat the new inscription goes onto. Confirm it below to use this coin.';
const UNCHECKED_FEE_STATEMENT = 'I know that the contents of this coin could not be checked, and whatever is on it goes to the miner as fee, where it is lost.';
/** The SDK's info line for a new inscription on a sat that already carries an inscription and stays the wallet's: the id in the notice's short form (ordpool-sdk 2a9bbf1). */
const reinscriptionInfo = (id: string): string => `The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(id)}. Both stay yours.`;
const ONE_ADDRESS_LINE = 'Your wallet keeps bitcoin and assets at one address.';
const INSCRIPTION_LINE = `Inscription ${shortenIdentifier(INSCRIPTION_ID)}`;
/** A rune on a coin, and its line as the notice shows it: the captured balance (runeOutputFixture, 1000.00 `@`) under this name. */
const RUNE_NAME = 'ORDPOOL•NOTICE';
const RUNE_LINE = `Rune ${RUNE_NAME} 1000 @`;
const NAMED_ASSETS_TEXT = (layout: string): string =>
  `Choose a coin for this payment ${INSCRIPTION_LINE} ${STAY_IF_PICKED} ${layout} Choose a coin`;
const UNNAMED_ASSETS_TEXT = (layout: string): string =>
  `Choose a coin for this payment It carries assets that could not be named. ${UNKNOWN_SENTENCE} ${layout} Choose a coin`;
const UNKNOWN_CONTENT_TEXT = (layout: string): string =>
  `Choose a coin for this payment What it carries could not be checked. ${UNKNOWN_SENTENCE} ${layout} Try again Choose a coin`;

/** Covers the inscription at the fixture's fee rate, and is at or below the auto-scan ceiling, so the row is scanned too. */
const COVERING_SCANNED = 20_000;
/** Covers the inscription and is above the auto-scan ceiling, so only the funding port classifies it. */
const COVERING_UNSCANNED = 60_000;

// These specs run the real ordpool-sdk through many event-loop turns per
// test; on a loaded machine one hook can need more than Jest's default 5 s,
// and a hook that times out keeps running into the next test.
jest.setTimeout(30_000);

describe('InscribeMintComponent funding causes (real ordpool-sdk)', () => {
  let net: FakeNetwork;
  let fixture: ComponentFixture<InscribeMintComponent>;
  let component: InscribeMintComponent;
  const realFetch = globalThis.fetch;

  afterEach(() => {
    fixture?.destroy();
    globalThis.fetch = realFetch;
    sdkConfig = HARNESS_CONFIG;
  });

  /** The SDK config the next boot builds its services with; a spec swaps the content-scan setting. */
  let sdkConfig: Cat21SdkConfig = HARNESS_CONFIG;

  /** The live rate, none until a test sends one. */
  let conversions$: BehaviorSubject<Record<string, number> | null>;
  // The history of another test would make the same file a repeat, which the page asks about.
  beforeEach(() => { localStorage.clear(); conversions$ = new BehaviorSubject<Record<string, number> | null>(null); });

  /**
   * Boot the page for `wallet` holding one `coin` whose two `/output` reads
   * answer `scan`, registered before the page reads anything, and settle the
   * funding panel past scanning once a file is chosen. `scanPort` replaces the orchestrator's
   * funding port for the unnamed-assets cases. `coin` may also be several
   * coins, each with its own scan answer (`scan` is then ignored).
   */
  async function boot(wallet: WalletInfo, coin: TxnOutput | ReadonlyArray<readonly [TxnOutput, CoinScan | null]>, scan: CoinScan | null, scanPort?: ContentScanPort, catNumbers?: ReadonlyMap<string, number>, recommendedFees$: Observable<ReturnType<typeof recommendedFeesFixture>> = of(recommendedFeesFixture()), settleFunding = true): Promise<void> {
    net = new FakeNetwork();
    const held = 'txid' in coin ? [[coin, scan] as const] : coin;
    net.utxosByAddress.set(wallet.paymentAddress, held.map(([c]) => c));
    held.forEach(([c, s]) => { if (s) { net.scans.set(outpointOf(c), s); } });
    catNumbers?.forEach((number, id) => net.catNumbers.set(id, number));
    net.install();
    TestBed.configureTestingModule({
      declarations: [InscribeMintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent],
      imports: [...ORDPOOL_FORMAT_PIPES, CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        ...sdkProviders(wallet, sdkConfig),
        ...(scanPort ? [{ provide: fundingContentScan, useValue: scanPort }] : []),
        { provide: StateService, useValue: { recommendedFees$, conversions$, fiatCurrency$: of('USD') } },
        { provide: SeoService, useValue: { setTitle: () => undefined, setDescription: () => undefined } },
      ],
    }).overrideComponent(InscribeMintComponent, {
      set: { template: fs.readFileSync(path.join(__dirname, 'inscribe-mint.component.html'), 'utf8') },
    });
    fixture = TestBed.createComponent(InscribeMintComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    // The fee-seed tests need the page before any fee recommendation arrives,
    // and without one the funding panel never settles.
    if (!settleFunding) { return; }
    pickFile();
    await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && !component.utxoLoading() && !component.repricing());
    // The coin cards render once the list is open ("Change" in Details); the
    // row assertions below read them, so a null here is never a closed list.
    component.openCoinList();
    fixture.detectChanges();
  }

  /**
   * Choose a small PNG through the page's own file input: the inscribe funding
   * requirement is derived from the content, so there is no verdict before it.
   * jsdom's File has no arrayBuffer() and its input has no settable `files`, so
   * both are supplied here.
   */
  function pickFile(): void {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([bytes], 'cat.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer.slice(0) });
    const input = q('[data-testid="inscribe-file-input"]');
    if (!(input instanceof HTMLInputElement)) { throw new Error('file input not rendered'); }
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
  }

  const q = (sel: string): HTMLElement | null => (fixture.nativeElement as HTMLElement).querySelector(sel);
  const inscribeButton = (): HTMLButtonElement => {
    const b = q('[data-testid="inscribe-btn"]');
    if (!(b instanceof HTMLButtonElement)) { throw new Error('inscribe button not rendered'); }
    return b;
  };

  // A port that only knows yes-or-no: valid per the SDK's UtxoClassification,
  // and the only way an asset coin reaches the policy without its names.
  const bareHasAssetsPort = (outpoint: string): ContentScanPort => ({
    classify: async (o: string) => {
      if (o !== outpoint) { throw new Error(`unexpected classify(${o})`); }
      return 'has-assets';
    },
  });

  // The cost line and Details show the SDK's numbers and follow every change
  // (HQ FORM-CONCEPT.md, the cost line): nothing on the page estimates.
  describe('the cost line follows the content', () => {
    const n = (v: number): string => formatSats(v).replace(/\u00A0/g, ' ');
    const line = (): string => textOf(q('[data-testid="inscribe-total-cost"]'));
    const shownFor = (p: InscribePreview): string => `You pay ${n(p.totalSpentSats)} sats ${n(p.commitVsize + p.revealVsize)} vB`;
    const preview = (): InscribePreview => {
      const p = component.activePreview();
      if (!p) { throw new Error('no preview for the funding coin'); }
      return p;
    };

    it('metadata raises the shown size by the part the SDK prices, and Details names that part', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const before = preview();
      expect(line()).toBe(shownFor(before));
      expect(before.revealBreakdown.inscriptions[0].metadata.weight).toBe(0);

      component.addMetadataRow();
      component.setMetadataRow(0, 'collection', 'ordpool cubes');
      await settle(() => fixture.detectChanges(), () => !component.repricing() && preview().revealBreakdown.inscriptions[0].metadata.weight > 0);

      const after = preview();
      const metadata = after.revealBreakdown.inscriptions[0].metadata;
      expect(after.revealVsize).toBeGreaterThan(before.revealVsize);
      expect(after.revealVsize - before.revealVsize).toBe(Math.ceil(after.revealWeight / 4) - Math.ceil(before.revealWeight / 4));
      expect(after.revealWeight - before.revealWeight).toBe(metadata.weight);
      expect(line()).toBe(shownFor(after));
      // Details lists it indented under the reveal, in the one grid: label, sats, (fiat), vB.
      const part = q('[data-testid="inscribe-cost-part"][data-part="Metadata"]');
      const cells = Array.from(part?.children ?? []).map((c) => textOf(c));
      expect(cells[0]).toBe('Metadata');
      expect(cells[1]).toBe(`${n(metadata.feeSats)} sats`);
      expect(cells[3]).toBe(`${metadata.vbytes} vB`);
    });
  });

  // The orchestrator keeps `ready` and the previous coin while it recomputes,
  // and mint() reads the new rate with the old pick: the button waits.
  describe('a fee rate change', () => {
    it('disables Inscribe and refuses a click until the recompute for the new rate has landed', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const button = (): HTMLButtonElement => q('[data-testid="inscribe-btn"]') as HTMLButtonElement;
      expect(button().disabled).toBe(false);
      const before = component.costView()?.totalSats;

      const mint = jest.spyOn((component as unknown as { orchestrator: { mint: () => Promise<unknown> } }).orchestrator, 'mint');
      component.onFeeRateInput('9');
      fixture.detectChanges();
      // The SDK marks the preview stale the moment the rate changes.
      expect((component as unknown as { snap: () => { previewUpToDate: boolean } }).snap().previewUpToDate).toBe(false);
      expect(component.repricing()).toBe(true);
      expect(button().disabled).toBe(true);
      expect(textOf(q('[data-testid="inscribe-repricing"]'))).toBe('Updating the price…');
      component.inscribe(separateAddressWallet());
      expect(component.mintLoading()).toBe(false);
      expect(mint).not.toHaveBeenCalled();

      await settle(() => fixture.detectChanges(), () => !component.repricing());
      expect(button().disabled).toBe(false);
      expect(q('[data-testid="inscribe-repricing"]')).toBeNull();
      expect(component.costView()?.totalSats).toBeGreaterThan(before ?? Infinity);
    });
  });

  describe('named-assets: a one-address wallet whose only covering coin carries a named inscription', () => {
    beforeEach(async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
    });

    it('renders the named-assets warning, naming the inscription, with the CTA disabled', () => {
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('named-assets');
      expect(textOf(warning)).toBe(NAMED_ASSETS_TEXT(ONE_ADDRESS_LINE));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning names what the coin carries', () => {
      expect(textOf(q('[data-testid="funding-warning-assets"]'))).toBe(INSCRIPTION_LINE);
      expect(q('[data-testid="funding-warning-assets"] a')?.getAttribute('title')).toBe(INSCRIPTION_ID);
    });

    // The one-address branch of the notice (audit F3). Picking the flagged coin resolves the
    // pick to asset-notice on this wallet too, and there the separate-address
    // reassurance is false: the ordinals share the spending address.
    it('after picking the flagged coin the notice says the ordinals share the spending address, never that they are separate', async () => {
      const pick = q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]');
      if (!(pick instanceof HTMLInputElement) || pick.disabled) { throw new Error('no pickable radio on the flagged coin'); }
      pick.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'notice');

      const notice = q('[data-testid="funding-asset-notice"]');
      expect(textOf(notice?.querySelector('[data-testid="funding-notice-layout"]') ?? null)).toBe(ONE_ADDRESS_LINE);
      expect(textOf(notice)).not.toContain('separate payment address');
      expect(textOf(notice?.querySelector('[data-testid="funding-notice-assets"]') ?? null)).toBe(INSCRIPTION_LINE);
    });

    it('does not mark the blocked coin as recommended', () => {
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(textOf(q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-assets"]'))).toBe(`Inscription ${shortenIdentifier(INSCRIPTION_ID)}`);
    });
  });

  describe('the warning says what happens to the assets when the coin is picked', () => {
    const OTHER_ID = 'd'.repeat(64) + 'i0';
    /** The last sat of the coin: behind the postage and the change, so it is part of the fee. */
    const LAST_SAT = COVERING_SCANNED - 1;
    const at = (offsets: ReadonlyArray<readonly [string, number]>): CoinScan => {
      const one = inscribedOutputFixture(offsets[0][0]);
      return { ...one, ord: { ...one.ord, inscriptions: offsets.map(([id]) => id) }, inscriptionOffset: new Map(offsets) };
    };

    it.each<[string, () => CoinScan, string]>([
      ['all come back as change', () => at([[INSCRIPTION_ID, 1000], [OTHER_ID, 2000]]), STAY_IF_PICKED],
      ['all go to the miners', () => at([[INSCRIPTION_ID, LAST_SAT]]), LEAVE_IF_PICKED],
      ['one comes back, one goes to the miners', () => at([[INSCRIPTION_ID, 1000], [OTHER_ID, LAST_SAT]]), SOME_LEAVE_IF_PICKED],
      ['a rune comes back', () => runeOutputFixture(RUNE_NAME), STAY_IF_PICKED],
      ['a cat without a position was not followed: the general sentence, no promise', () => catOutputFixture(), LEAVE_SENTENCE],
    ])('%s', async (_case, scan, sentence) => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), scan());
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('named-assets');
      expect(textOf(q('[data-testid="funding-warning"] [data-testid="funding-notice-sentence"]'))).toBe(sentence);
      expect(inscribeButton().disabled).toBe(true);
    });

    it('keeps its word: after picking a coin of which one asset leaves, exactly that one has to be confirmed', async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), at([[INSCRIPTION_ID, 1000], [OTHER_ID, LAST_SAT]]));
      (q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.consentRequests().length > 0);
      const statements = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-consent-statement"]')).map((e) => textOf(e));
      expect(statements).toEqual([`I know that Inscription ${shortenIdentifier(OTHER_ID)} goes to the miner as fee and is lost.`]);
      expect(q('[data-testid="inscribe-consent-0"] [data-testid="asset-list"] li a')?.getAttribute('title')).toBe(OTHER_ID);
      expect((q('[data-testid="inscribe-consent-check-0"]') as HTMLInputElement).checked).toBe(false);
      expect(q('[data-testid="inscribe-consent-check-1"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(true);
    });
  });

  describe('unnamed-assets: the port says has-assets and names nothing', () => {
    it('the open coin list says, above the cards, how to go on', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(textOf(q('[data-testid="coin-list-expert-line"]'))).toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
    });

    it('renders the unnamed-assets warning with the CTA disabled, on a separate-address wallet', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('unnamed-assets');
      expect(textOf(warning)).toBe(UNNAMED_ASSETS_TEXT(SEPARATE_LINE));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan could not identify what the coin carries', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('assets that could not be named');
    });

    it('does not mark the blocked coin as recommended', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
    });
  });

  describe('unknown-content: the only covering coin\'s scan fails', () => {
    it('the open coin list says, above the cards, that the coins could not be checked and how to go on', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="coin-list-expert-line"]'))).toBe('What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.');
    });

    it('blocks a SEPARATE-address wallet too: unknown-content warning, CTA disabled', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('unknown-content');
      expect(textOf(warning)).toBe(UNKNOWN_CONTENT_TEXT(SEPARATE_LINE));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('renders the same warning on a one-address wallet', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(oneAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toBe(UNKNOWN_CONTENT_TEXT(ONE_ADDRESS_LINE));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan got no answer and offers the retry', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('could not be checked');
      expect(textOf(q('[data-testid="funding-warning-retry"]'))).toBe('Try again');
    });

    it('does not mark the blocked coin as recommended', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(textOf(q('[data-testid="utxo-row"][data-bucket="failed"]'))).toContain('What it carries could not be checked.');
    });

    it('Retry scan re-decides once ord answers: the coin is clean, recommended, and the CTA enables', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      net.scans.set(outpointOf(coin), cleanOutputFixture());
      const retry = q('[data-testid="funding-warning-retry"]');
      if (!retry) { throw new Error('Retry scan not rendered in the warning'); }
      retry.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      expect(inscribeButton().disabled).toBe(false);
      expect(textOf(q('[data-testid="utxo-recommended"]'))).toBe('Recommended');
    });
  });

  describe('an actionable recommendation keeps its marker', () => {
    it('auto: a clean covering coin is marked recommended, CTA enabled', async () => {
      const coin = electrsUtxo('e', COVERING_SCANNED);
      await boot(oneAddressWallet(), coin, cleanOutputFixture());
      expect(component.fundingCta().kind).toBe('ready');
      expect(textOf(q('[data-testid="utxo-recommended"]'))).toBe('Recommended');
      expect(q('[data-testid="utxo-recommended"]')?.getAttribute('title'))
        .toBeNull(); // the badge is the SDK's word alone, no tooltip of the page's own
      expect(inscribeButton().disabled).toBe(false);
    });

    // A coin with assets is never "Recommended" (ordpool-sdk 5857c66): the
    // coin the flow would spend is marked "Best fit" in its place.
    it('asset-notice: a named-asset coin on a separate-address wallet is marked Best fit, never Recommended, CTA enabled', async () => {
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="utxo-best-fit-spent"]'))).toBe('Best fit');
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });

    // The separate-address branch of the notice (audit F3).
    it('asset-notice on a separate-address wallet keeps the reassurance and names the coin\'s assets', async () => {
      await boot(separateAddressWallet(), electrsUtxo('f', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
      expect(textOf(q('[data-testid="funding-asset-notice"] [data-testid="funding-notice-layout"]'))).toBe(SEPARATE_LINE);
      expect(textOf(q('[data-testid="funding-asset-notice"]'))).not.toContain(ONE_ADDRESS_LINE);
      expect(textOf(q('[data-testid="funding-asset-notice"] [data-testid="funding-notice-assets"]'))).toBe(INSCRIPTION_LINE);
    });
  });

  // ordpool-sdk ad62e0c, UtxoAssetDetail.incomplete: assets were found but
  // ord could not answer for everything (here a full ord sending `runes: null`,
  // which is "not indexed for runes"). The coin is never "named": the box names
  // what was found and says the rest could not be checked.
  describe('incomplete: an inscription found, runes not indexed', () => {
    const INCOMPLETE_INSCRIPTION = '1'.repeat(64) + 'i0';
    /** The captured inscribed answer with ord's `runes` null, as an ord without a rune index sends it. */
    const incompleteScan = (): CoinScan => {
      const fx = inscribedOutputFixture(INCOMPLETE_INSCRIPTION);
      return { ...fx, ord: { ...fx.ord, runes: null } as unknown as typeof fx.ord };
    };
    const INCOMPLETE_TEXT = `Inscription ${shortenIdentifier(INCOMPLETE_INSCRIPTION)} Other content on this coin could not be checked`;

    it('the only coin: the warning names the inscription, says the rest could not be checked, and stands before the disabled button', async () => {
      await boot(separateAddressWallet(), electrsUtxo('1', COVERING_SCANNED), incompleteScan());
      const warning = q('[data-testid="funding-warning"]');
      if (!warning) { throw new Error('no warning for an incomplete coin'); }
      expect(warning.getAttribute('data-cause')).toBe('unknown-content');
      expect(textOf(warning.querySelector('[data-testid="funding-notice-heading"]'))).toBe('Choose a coin for this payment');
      expect(textOf(warning.querySelector('[data-testid="funding-warning-assets"]'))).toBe(INCOMPLETE_TEXT);
      expect(inscribeButton().disabled).toBe(true);
      expect(warning.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('picked by hand over a clean coin: asked first, then the notice names the inscription and says the rest could not be checked, before the button', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const incomplete = electrsUtxo('1', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [incomplete, incompleteScan()]], null);
      const radio = q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]');
      if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error('no pickable radio on the incomplete coin'); }
      radio.click();
      // The scan named the inscription, but with runes unread the read cannot say which sat it is on, so the SDK asks before this coin pays.
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.consentRequests().length === 1);
      expect(textOf(q('[data-testid="inscribe-consent-lead"]'))).toBe(`The coin paying for this inscription carries Inscription ${shortenIdentifier(INCOMPLETE_INSCRIPTION)}, but on which of its sats could not be checked. Confirm it below to use this coin.`);
      // The runes were not read, so a second statement under the same tick says that the named inscription may not be all.
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-consent-0"] [data-testid="inscribe-consent-statement"]')).map((e) => textOf(e))).toEqual([
        `I know that this coin carries Inscription ${shortenIdentifier(INCOMPLETE_INSCRIPTION)}, but not on which of its sats, so the new inscription may go onto it, and it goes to the miner as fee, where it is lost.`,
        UNCHECKED_FEE_STATEMENT,
      ]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(true);
      (q('[data-testid="inscribe-consent-check-0"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind === 'notice');
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the pick'); }
      expect(textOf(notice.querySelector('[data-testid="funding-notice-heading"]'))).toBe('This payment uses a coin whose contents could not be checked');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-assets"]'))).toBe(INCOMPLETE_TEXT);
      expect(inscribeButton().disabled).toBe(false);
      expect(notice.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  // ordpool-sdk ad62e0c, UtxoAssetDetail.rareSats: every rare sat on a coin is
  // named, each linked to its sat page, not only the rarest.
  describe('a coin with two block starts', () => {
    it('its card shows two rare-sat lines, each linked to /sat/<n>', async () => {
      const rare = rareSatOutputFixture();
      const twoStarts: Array<[number, number]> = [[10_080_000_000_000, 10_080_000_010_000], [735_000_000_000, 735_000_010_000]];
      const scan: CoinScan = {
        ord: { ...rare.ord, sat_ranges: twoStarts, value: COVERING_SCANNED } as typeof rare.ord,
        cat21Ord: { ...rare.cat21Ord, sat_ranges: twoStarts, value: COVERING_SCANNED } as typeof rare.cat21Ord,
      };
      await boot(oneAddressWallet(), electrsUtxo('2', COVERING_SCANNED), scan);
      const links = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="utxo-row"] [data-testid="utxo-rare-sat-link"]'));
      expect(links.map((a) => a.getAttribute('href'))).toEqual([cat21SatUrl(10_080_000_000_000), cat21SatUrl(735_000_000_000)]);
    });
  });

  // ordpool-sdk 477d662: an ord answer without an address is never clean (the
  // scan cannot tell which network it read), so the coin is unchecked: the
  // warning says so and the button stays off.
  describe('an ord answer without an address', () => {
    it('the only coin is unchecked, never clean: unknown-content warning, button disabled', async () => {
      const fx = cleanOutputFixture();
      const { address: _ordAddress, ...ordWithoutAddress } = fx.ord;
      await boot(separateAddressWallet(), electrsUtxo('3', COVERING_SCANNED), { ...fx, ord: ordWithoutAddress as typeof fx.ord });
      expect(component.fundingCta().kind).toBe('warning');
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(inscribeButton().disabled).toBe(true);
    });
  });

  // A locked button without a reason is a dead end, so the two are pinned
  // together: whatever locks the choice of a coin, the warning above the button
  // says what the coin carries. It is the reason that is asserted, never the
  // lock alone.
  describe('locked always means: the warning is visible', () => {
    const expectLockedWithReason = (lines: ReadonlyArray<string>): void => {
      expect(component.fundingStatus()).toBe('expert-required');
      expect(inscribeButton().disabled).toBe(true);
      const warning = q('[data-testid="funding-warning"]');
      expect(textOf(warning?.querySelector('[data-testid="funding-notice-heading"]') ?? null)).toBe('Choose a coin for this payment');
      expect(Array.from(warning?.querySelectorAll('[data-testid="funding-warning-assets"] li') ?? []).map((li) => textOf(li))).toEqual(lines);
      expect(textOf(warning?.querySelector('[data-testid="funding-notice-sentence"]') ?? null)).not.toBe('');
    };
    const COULD_NOT_BE_CHECKED = ['What it carries could not be checked.'];

    it.each<[string, () => WalletInfo, () => CoinScan, string[]]>([
      ['an inscription, one address', oneAddressWallet, () => leavingInscriptionFixture(INSCRIPTION_ID), [INSCRIPTION_LINE]],
      ['a rune, one address', oneAddressWallet, () => runeOutputFixture(RUNE_NAME), [RUNE_LINE]],
      ['no answer, one address', oneAddressWallet, () => 'ord-unavailable', COULD_NOT_BE_CHECKED],
      ['no answer, separate addresses', separateAddressWallet, () => 'ord-unavailable', COULD_NOT_BE_CHECKED],
      ['not indexed yet, separate addresses', separateAddressWallet, () => notIndexedOutputFixture(), COULD_NOT_BE_CHECKED],
    ])('%s', async (_case, wallet, scan, lines) => {
      await boot(wallet(), electrsUtxo('a', COVERING_SCANNED), scan());
      expectLockedWithReason(lines);
    });

    it('assets without a name, separate addresses', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expectLockedWithReason(['It carries assets that could not be named.']);
    });

    // SEAM TEST, load-bearing: the lock and the notice are two answers of the
    // SDK, the status and `fundingNoticeView`. Here every asset of the coin
    // stays on the landing sat, which needs no notice once the coin is being
    // spent, while the status still locks the button.
    it.each<[string, () => CoinScan, string[]]>([
      ['an inscription', () => leavingInscriptionFixture(INSCRIPTION_ID), [INSCRIPTION_LINE]],
      ['a rune', () => runeOutputFixture(RUNE_NAME), [RUNE_LINE]],
    ])('also when everything on the coin would stay: %s', async (_case, scan, lines) => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), scan());
      const { snap } = component as unknown as { snap: WritableSignal<InscribeSnapshot> };
      const rec = snap().fundingRecommendation;
      const coin = rec.recommended;
      if (!coin?.assets) { throw new Error('the locked coin names no assets'); }
      const { inscriptionIds, runeNames } = coin.assets;
      const landingCovered = { inscriptionIds, runeNames, catIds: [], rareSats: [] };
      snap.set({ ...snap(), fundingRecommendation: { ...rec, recommended: { ...coin, landingCovered } } });
      fixture.detectChanges();
      expectLockedWithReason(lines);
    });
  });

  // Every funding box stands BEFORE the button it explains, in every state:
  // a reader meets what the coin carries, or that it could not be named or
  // checked, before the click (HQ rule: a notice shown after the click does
  // not count).
  describe('every funding box stands before the button', () => {
    const expectBefore = (box: HTMLElement | null): void => {
      if (!box) { throw new Error('funding box not rendered'); }
      expect(box.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    /** Pick the only coin; its contents are unchecked, so the request stands before the button first, then the notice after the tick. */
    const pickOnly = async (): Promise<void> => {
      const radio = q('[data-testid="utxo-row"] [data-testid="utxo-row-pick"]');
      if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error('no pickable radio'); }
      radio.click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.consentRequests().length === 1);
      expectBefore(q('[data-testid="inscribe-consent"]'));
      (q('[data-testid="inscribe-consent-check-0"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind === 'notice');
    };

    it('asset-notice: a named inscription on a separate-address wallet', async () => {
      await boot(separateAddressWallet(), electrsUtxo('f', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expectBefore(q('[data-testid="funding-asset-notice"]'));
    });

    it('expert-required, named assets: a one-address wallet whose only coin carries an inscription', async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('named-assets');
      expect(inscribeButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, failed: the only coin\'s scan got no answer', async () => {
      await boot(separateAddressWallet(), electrsUtxo('d', COVERING_SCANNED), 'ord-unavailable');
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(inscribeButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, unnamed: the port says has-assets and names nothing', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unnamed-assets');
      expect(inscribeButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, incomplete: ord has not indexed the only coin yet', async () => {
      await boot(separateAddressWallet(), electrsUtxo('c', COVERING_SCANNED), notIndexedOutputFixture());
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(inscribeButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('a hand-picked coin whose scan failed: the notice', async () => {
      await boot(separateAddressWallet(), electrsUtxo('d', COVERING_SCANNED), 'ord-unavailable');
      await pickOnly();
      expectBefore(q('[data-testid="funding-asset-notice"]'));
    });

    it('a hand-picked coin with unnamed assets: the notice', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      await pickOnly();
      expectBefore(q('[data-testid="funding-asset-notice"]'));
    });
  });

  // A coin the person picks by hand is spent with a notice and the button
  // enabled. The notice says what is on the coin, and where nothing could be
  // named it says exactly that: never a box that names nothing and claims
  // nothing.
  describe('a hand-picked coin: the notice names what it carries, or says it could not', () => {
    /** Pick the coin in the row `rowSelector` and wait until the SDK answered: a notice, or a request to confirm. */
    async function pick(rowSelector: string): Promise<void> {
      const radio = q(`${rowSelector} [data-testid="utxo-row-pick"]`);
      if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error(`no pickable radio in ${rowSelector}`); }
      radio.click();
      await settle(() => fixture.detectChanges(), () => !component.repricing()
        && (component.fundingCta().kind === 'notice' || component.consentRequests().length > 0));
    }
    async function pickCoin(rowSelector: string): Promise<HTMLElement> {
      await pick(rowSelector);
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the pick'); }
      return notice;
    }

    /**
     * A coin whose contents could not be read: the sat the new inscription
     * lands on is unchecked, so the SDK asks before the coin pays. Before the
     * tick: its sentence above one unticked checkbox, the button off, no
     * notice. After the tick: the notice saying what could not be checked.
     */
    async function pickUncheckedAndConfirm(rowSelector: string): Promise<HTMLElement> {
      await pick(rowSelector);
      expect(component.consentRequests().map((r) => [r.role, r.reason])).toEqual([['funding', 'funding-sat-unconfirmed']]);
      expect(textOf(q('[data-testid="inscribe-consent-lead"]'))).toBe(UNCHECKED_LANDING_LEAD);
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid^="inscribe-consent-check-"]').length).toBe(1);
      const box = q('[data-testid="inscribe-consent-check-0"]');
      if (!(box instanceof HTMLInputElement)) { throw new Error('no consent checkbox'); }
      expect(box.checked).toBe(false);
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-consent-0"] [data-testid="inscribe-consent-statement"]')).map((e) => textOf(e)))
        .toEqual([UNCHECKED_FEE_STATEMENT]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid="inscribe-blocked-reason"]')).toBeNull();
      expect(q('[data-testid="funding-refusal-choose-coin"]')).not.toBeNull();
      expect(inscribeButton().disabled).toBe(true);
      box.click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind === 'notice');
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the tick'); }
      return notice;
    }

    it('a coin whose scan failed: asked first, then "contents could not be checked", nothing named, Inscribe enabled', async () => {
      await boot(separateAddressWallet(), electrsUtxo('d', COVERING_SCANNED), 'ord-unavailable');
      const notice = await pickUncheckedAndConfirm('[data-testid="utxo-row"][data-bucket="failed"]');
      expect(textOf(notice)).toBe(`This payment uses a coin whose contents could not be checked ${UNKNOWN_SENTENCE} ${SEPARATE_LINE} Choose another coin`);
      expect(notice.querySelector('[data-testid="funding-notice-assets"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });

    it('a coin with assets the scan could not name: asked first, then "assets that could not be named", Inscribe enabled', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      const notice = await pickUncheckedAndConfirm('[data-testid="utxo-row"]');
      expect(textOf(notice)).toBe(`This payment uses a coin with assets that could not be named ${UNKNOWN_SENTENCE} ${ONE_ADDRESS_LINE} Choose another coin`);
      expect(inscribeButton().disabled).toBe(false);
    });

    it('a rune coin: the notice names the rune', async () => {
      await boot(oneAddressWallet(), electrsUtxo('9', COVERING_SCANNED), runeOutputFixture(RUNE_NAME));
      const notice = await pickCoin('[data-testid="utxo-row"][data-bucket="assets"]');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-heading"]'))).toBe('This payment uses a coin that carries assets');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-assets"]'))).toBe(RUNE_LINE);
      expect(inscribeButton().disabled).toBe(false);
    });

    it('an inscription coin picked over a clean recommendation, its inscription on the landing sat: named once, as the info line, and no notice', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [inscribed, inscribedOutputFixture(INSCRIPTION_ID)]], null);
      expect(component.fundingCta().kind).toBe('ready');
      (q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.resolvedFundingCoin()?.txid === inscribed.txid && component.landingInfo().length === 1);
      // The new inscription lands on the inscribed sat and both stay with the
      // wallet: the SDK says so once, as the info line, and the notice that
      // would say the inscription leaves the coin is not there.
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-landing-info-line"]')).map((e) => textOf(e)))
        .toEqual([reinscriptionInfo(INSCRIPTION_ID)]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid^="inscribe-consent-check-"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });

    it('an inscription coin picked over a clean recommendation, its inscription off the landing sat: the notice names the inscription id, no info line', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED);
      const wallet = separateAddressWallet();
      // ord places the inscription 1000 sats into the coin: the new inscription goes onto sat 0, and the inscription leaves with the coin.
      await boot(wallet, [[clean, cleanOutputFixture()], [inscribed, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      const notice = await pickCoin('[data-testid="utxo-row"][data-bucket="assets"]');
      expect(textOf(notice)).toBe(`This payment uses a coin that carries assets ${INSCRIPTION_LINE} ${HOME_SENTENCE} ${SEPARATE_LINE} Choose another coin`);
      expect(notice.querySelector('[data-testid="funding-notice-assets"] a')?.getAttribute('title')).toBe(INSCRIPTION_ID);
      expect(component.resolvedFundingCoin()?.txid).toBe(inscribed.txid);
      expect(component.landingInfo()).toEqual([]);
      expect(inscribeButton().disabled).toBe(false);
    });
  });

  // SEAM TEST, load-bearing: the SDK's own suite proves withoutActionInputs on
  // a constructed batch; this proves ordpool's page, resolving a parent id
  // through ord the way production does, never offers the parent's coin as the
  // coin that pays. On a one-address wallet that coin sits among the funding
  // coins, and a commit paid with it conflicts with its own reveal.
  // SEAM TEST, load-bearing: the SDK's own suite proves checkActionInputs;
  // this proves ordpool's picker hands findRareSatsInOutputs the content scan
  // and renders what comes back. A sat-source coin that carries an inscription
  // beside its rare sat is named and refused, and offers no "Inscribe here".
  // ordpool-sdk 5857c66: with the rare palindrome check on, a coin whose sats
  // hold a rare palindrome carries an asset, worded and linked by the SDK.
  // Mainnet always has the check on; the harness runs on regtest, where a
  // setting turns it on, as one e2e lane does.
  describe('a rare palindrome sat, with the palindrome check on', () => {
    const PALIBLOCK = 55_123_432_155; // the SDK's own paliblock example (sat-palindrome.node.spec.ts)

    /** A covering coin whose sats start `offset` sats before the paliblock sat, so that sat sits at `offset`. */
    function palindromeCoin(offset: number): CoinScan {
      const clean = cleanOutputFixture();
      const ranges: Array<[number, number]> = [[PALIBLOCK - offset, PALIBLOCK - offset + COVERING_SCANNED]];
      return { ord: { ...clean.ord, sat_ranges: ranges } as typeof clean.ord, cat21Ord: { ...clean.cat21Ord, sat_ranges: ranges } as typeof clean.cat21Ord };
    }

    // Away from the landing sat the palindrome sat goes where the coin's tail
    // goes: the notice names it.
    it('away from the landing sat, the notice names the palindrome sat, linked to its sat page, before the button', async () => {
      sdkConfig = { ...HARNESS_CONFIG, contentScan: { network: Network.Regtest, rarePalindromes: 'on' } };
      await boot(separateAddressWallet(), electrsUtxo('9', COVERING_SCANNED), palindromeCoin(1_000));
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice for a palindrome coin'); }
      expect(textOf(notice.querySelector('[data-testid="funding-notice-assets"]'))).toBe(`Rare sat: Paliblock palindrome ${PALIBLOCK}`);
      expect(notice.querySelector('[data-testid="funding-notice-assets"] a')?.getAttribute('href')).toBe(cat21SatUrl(PALIBLOCK));
      expect(notice.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(q('[data-testid="inscribe-landing-info-line"]')).toBeNull();
    });

    // On the landing sat it goes to the wallet's own ordinals address under the
    // new inscription: one info line in the SDK's words, no notice, no checkbox.
    it('on the landing sat, the palindrome sat is one info line, out of the notice, with no checkbox', async () => {
      sdkConfig = { ...HARNESS_CONFIG, contentScan: { network: Network.Regtest, rarePalindromes: 'on' } };
      await boot(separateAddressWallet(), electrsUtxo('9', COVERING_SCANNED), palindromeCoin(0));
      const rare = rareSatInSentence({ sat: String(PALIBLOCK), block: 0, kind: 'paliblock' });
      expect([...document.querySelectorAll('[data-testid="inscribe-landing-info-line"]')].map(textOf)).toEqual([
        `The new inscription is inscribed on ${rare}. The rare sat is not lost: it stays yours and now carries the new inscription.`,
      ]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid^="inscribe-consent-check-"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });
  });

  describe('the rare-sat picker with the real SDK', () => {
    async function scanPicker(scan: CoinScan, inscriptionOnTheRareSat = false, wallet: WalletInfo = separateAddressWallet()): Promise<HTMLElement> {
      const satCoin = electrsUtxo('5', COVERING_SCANNED);
      await boot(wallet, electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.utxosByAddress.set(wallet.ordinalsAddress, [satCoin]);
      // The coin sits at the wallet's ordinals address, so ord names that address, as on chain.
      net.scans.set(outpointOf(satCoin), scan === 'ord-unavailable' ? scan : { ...scan, ord: { ...scan.ord, address: wallet.ordinalsAddress }, cat21Ord: { ...scan.cat21Ord, address: wallet.ordinalsAddress } });
      if (inscriptionOnTheRareSat) { net.ordInscriptions.set(INSCRIPTION_ID, ordInscriptionAnswer(INSCRIPTION_ID, satCoin, wallet.ordinalsAddress)); }
      await component.scanForRareSats(wallet.ordinalsAddress);
      fixture.detectChanges();
      const row = q('[data-testid="inscribe-raresat-row-0"]');
      if (!row) { throw new Error('no rare-sat row'); }
      return row;
    }

    // ordpool-sdk 6002322: a coin that carries more than the chosen sat is no
    // longer refused in the picker; the row names what goes along and says
    // the person confirms it on the next step, and keeps Inscribe here.
    it('a rare sat on a coin that also carries an inscription: the row names the inscription and the next step, Inscribe here stays', async () => {
      const rare = rareSatOutputFixture();
      const row = await scanPicker({ ...rare, ord: { ...rare.ord, inscriptions: [INSCRIPTION_ID] } as typeof rare.ord });
      expect(textOf(row.querySelector('[data-testid="inscribe-raresat-pick-0"]'))).toBe('Inscribe here');
      expect(textOf(row.querySelector('[data-testid="inscribe-raresat-warning-0"] .mint-notice-assets'))).toContain(INSCRIPTION_LINE);
      expect(textOf(row.querySelector('[data-testid="inscribe-raresat-warning-sentence-0"]'))).toBe('You confirm this on the next step.');
      expect(row.querySelector('[data-testid="inscribe-raresat-refusal-0"]')).toBeNull();
      // The chosen sat's own line stays above the warning; a line the warning repeats stands once.
      const own = Array.from(row.querySelectorAll('[data-testid="inscribe-raresat-content-0"] li')).map((e) => textOf(e));
      const warned = Array.from(row.querySelectorAll('[data-testid="inscribe-raresat-warning-0"] li')).map((e) => textOf(e));
      expect(own).toEqual(['Rare sat from block 2016']);
      expect(warned).toContain(INSCRIPTION_LINE);
      expect(own.filter((l) => warned.includes(l))).toEqual([]);
    });

    // A reinscription: the chosen sat already carries an inscription. The new
    // inscription goes to the wallet's own ordinals address, so both stay
    // with the wallet: the SDK words it as an info line, no checkbox, and the
    // button stays on (ordpool-sdk 2a9bbf1, landingInfo).
    describe('a reinscription onto a sat that already carries an inscription, to the wallet\'s own address', () => {
      /**
       * The rare-sat picker's coins open on the sat rareSatOutputFixture names
       * (the first sat of block 2016, ord rarity "rare"), the sat the new
       * inscription goes onto: the SDK names it beside the inscription
       * (ordpool-sdk 9cf0510a), in its own words (rareSatGroupInSentence).
       */
      const PICKED_RARE = rareSatGroupInSentence([{ sat: String(rareSatOutputFixture().ord.sat_ranges[0][0]), block: 2016, kind: 'rare' }]);
      // Pinned with the SDK's no-break spaces ("block 2016" stays on one line):
      // the lines are read raw below, not folded.
      const infoLine = (id: string): string =>
        keepNumbersOnOneLine(`The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(id)}, which is also ${PICKED_RARE}. Both stay yours.`);
      const infoLines = (): string[] => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-landing-info-line"]')).map((e) => (e.textContent ?? '').trim());
      let leather: ReturnType<typeof installLeatherSigner>;
      afterEach(() => leather?.uninstall());

      /** Pick the rare sat that carries `INSCRIPTION_ID` and wait for the SDK's landing info. */
      async function pickInscribedSat(): Promise<void> {
        leather = installLeatherSigner();
        const rare = rareSatOutputFixture();
        const row = await scanPicker({ ...rare, ord: { ...rare.ord, inscriptions: [INSCRIPTION_ID] } as typeof rare.ord }, true, separateAddressLeatherWallet());
        (row.querySelector('[data-testid="inscribe-raresat-pick-0"]') as HTMLButtonElement).click();
        await settle(() => fixture.detectChanges(), () => !component.repricing() && component.landingInfo().length === 1);
      }

      it('one info line, the SDK sentence word for word, no checkbox, before the enabled button', async () => {
        await pickInscribedSat();
        expect(infoLines()).toEqual([infoLine(INSCRIPTION_ID)]);
        expect(component.consentRequests()).toEqual([]);
        expect(q('[data-testid^="inscribe-consent-check-"]')).toBeNull();
        expect(q('[data-testid="inscribe-blocked-reason"]')).toBeNull();
        expect(inscribeButton().disabled).toBe(false);
        const info = q('[data-testid="inscribe-landing-info"]');
        expect(info && (info.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
        // Information, not a warning: no warning style around it, and not on the button.
        expect(info?.closest('.mint-danger, .mint-attention, button')).toBeNull();
      });

      it('Inscribe reaches the wallet without a tick', async () => {
        await pickInscribedSat();
        expect(component.fundingCta().kind).toBe('ready');
        inscribeButton().click();
        await settle(() => fixture.detectChanges(), () => leather.requests.length > 0);
        expect(leather.requests.length).toBeGreaterThan(0);
      });

      it('another coin names its own inscription, and the line follows the pick back', async () => {
        leather = installLeatherSigner();
        const wallet = separateAddressLeatherWallet();
        const SECOND_ID = `${'d'.repeat(64)}i0`;
        const coinA = electrsUtxo('5', COVERING_SCANNED);
        const coinB = electrsUtxo('6', COVERING_SCANNED);
        await boot(wallet, electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
        net.utxosByAddress.set(wallet.ordinalsAddress, [coinA, coinB]);
        const rare = rareSatOutputFixture();
        for (const [coin, id] of [[coinA, INSCRIPTION_ID], [coinB, SECOND_ID]] as const) {
          net.scans.set(outpointOf(coin), { ...rare, ord: { ...rare.ord, inscriptions: [id], address: wallet.ordinalsAddress }, cat21Ord: { ...rare.cat21Ord, address: wallet.ordinalsAddress } } as CoinScan);
          net.ordInscriptions.set(id, ordInscriptionAnswer(id, coin, wallet.ordinalsAddress));
        }
        await component.scanForRareSats(wallet.ordinalsAddress);
        fixture.detectChanges();
        const pick = (i: number): void => (q(`[data-testid="inscribe-raresat-pick-${i}"]`) as HTMLButtonElement).click();
        const infoNames = (id: string) => (): boolean => !component.repricing() && component.landingInfo().length === 1 && component.landingInfo()[0].text.includes(shortenIdentifier(id));

        pick(0);
        await settle(() => fixture.detectChanges(), infoNames(INSCRIPTION_ID));
        expect(infoLines()).toEqual([infoLine(INSCRIPTION_ID)]);
        pick(1);
        await settle(() => fixture.detectChanges(), infoNames(SECOND_ID));
        expect(infoLines()).toEqual([infoLine(SECOND_ID)]);
        pick(0);
        await settle(() => fixture.detectChanges(), infoNames(INSCRIPTION_ID));
        expect(infoLines()).toEqual([infoLine(INSCRIPTION_ID)]);
        expect(q('[data-testid^="inscribe-consent-check-"]')).toBeNull();
        expect(inscribeButton().disabled).toBe(false);
      });
    });

    it('a rare sat alone on its coin: Inscribe here, no refusal', async () => {
      const row = await scanPicker(rareSatOutputFixture());
      expect(textOf(row.querySelector('[data-testid="inscribe-raresat-pick-0"]'))).toBe('Inscribe here');
      expect(row.querySelector('[data-testid="inscribe-raresat-refusal-0"]')).toBeNull();
    });
  });

  describe('a batch with a parent on a one-address wallet', () => {
    const wallet = oneAddressWallet();
    const parentCoin = electrsUtxo('7', COVERING_SCANNED);
    const plain = electrsUtxo('e', COVERING_SCANNED);
    const parentId = `${parentCoin.txid}i0`;

    /** A batch of one file whose parent `parentId` sits on `parentCoin`, scanned as `parentScan`, resolved through ord the way production does. */
    async function bootBatchWithParent(parentScan: CoinScan): Promise<void> {
      // The parent's coin sits at the wallet's ordinals address, so ord names
      // that address for it, as it does on chain; the reveal returns it there.
      if (parentScan === 'ord-unavailable') { throw new Error('a parent needs an ord answer'); }
      const atWallet: CoinScan = { ...parentScan, ord: { ...parentScan.ord, address: wallet.ordinalsAddress } };
      await boot(wallet, [[parentCoin, atWallet], [plain, cleanOutputFixture()]], null, undefined, undefined, of(recommendedFeesFixture()), false);
      net.ordInscriptions.set(parentId, ordInscriptionAnswer(parentId, parentCoin, wallet.ordinalsAddress));
      component.selectMode('batch');
      fixture.detectChanges();
      const bytes = new TextEncoder().encode('child');
      const file = new File([bytes], 'child.txt', { type: 'text/plain' });
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer.slice(0) });
      const input = q('[data-testid="inscribe-batch-input"]');
      if (!(input instanceof HTMLInputElement)) { throw new Error('batch input not rendered'); }
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change'));
      component.addBatchParentRow();
      component.onBatchParentIdChange(0, parentId);
      await settle(() => fixture.detectChanges(), () => component.resolvedParents() !== null
        && component.fundingCta().kind !== 'scanning' && !component.utxoLoading() && !component.repricing());
    }

    /** Inscribe is live and nothing stands in its way: no refusal, no notice, no warning. */
    function expectNothingInTheWay(): void {
      expect(component.fundingCta().kind).toBe('ready');
      expect(q('[data-testid="inscribe-blocked-reason"]')).toBeNull();
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid="funding-warning"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    }

    it('the parent\'s coin is no funding row and no candidate; the plain coin pays', async () => {
      await bootBatchWithParent(inscribedOutputFixture(parentId));
      expect(component.resolvedParents()?.map((p) => p.outpoint)).toEqual([outpointOf(parentCoin)]);
      const snap = (component as unknown as { snap: () => InscribeSnapshot }).snap();
      expect(snap.simulations.map((row) => outpointOf(row.utxo))).toEqual([outpointOf(plain)]);
      expect(snap.fundingRecommendation.candidates.map(outpointOf)).toEqual([outpointOf(plain)]);
      expect(component.resolvedFundingCoin()?.txid).toBe(plain.txid);
      component.openCoinList();
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="utxo-row"]').length).toBe(1);
    });

    // ordpool-sdk 5857c66 (Johannes' decision): whatever else sits on a parent
    // coin goes back unchanged to the address it was found at, so it is no
    // reason for a notice or a block.
    it('a parent coin that carries a second inscription: Inscribe stays live, no refusal, no notice', async () => {
      const fx = inscribedOutputFixture(parentId);
      await bootBatchWithParent({ ...fx, ord: { ...fx.ord, inscriptions: [parentId, '8'.repeat(64) + 'i0'] } as typeof fx.ord });
      expectNothingInTheWay();
      expect((component as unknown as { snap: () => InscribeSnapshot }).snap().actionInputRefusal).toBeNull();
    });

    it('a parent the SDK inscribed itself, with the free cat of its own mint on the coin, is usable as a parent', async () => {
      const fx = inscribedOutputFixture(parentId);
      await bootBatchWithParent({ ord: fx.ord, cat21Ord: catOutputFixture(parseCatId(parentCoin.txid)).cat21Ord });
      expectNothingInTheWay();
      expect((component as unknown as { snap: () => InscribeSnapshot }).snap().actionInputRefusal).toBeNull();
    });
  });

  // The other side of the info line: a batch's first inscription lands on the
  // paying coin's first sat, and with its own destination at an address that
  // is not the wallet's, the inscription already on that sat leaves the wallet
  // with it. That is a reinscription the person confirms: one checkbox with the
  // SDK's statement, the button off until the tick.
  describe('a batch entry sent to a foreign address, paid by a coin whose first sat carries an inscription', () => {
    // An x-only key of the generator point (secp256k1 G): a valid regtest taproot address the wallet does not own.
    const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, toScureNetwork(HARNESS_NETWORK)).address as string;

    async function bootForeignBatch(): Promise<void> {
      const wallet = separateAddressWallet();
      await boot(wallet, electrsUtxo('f', COVERING_SCANNED), inscribedOutputFixture(INSCRIPTION_ID));
      component.selectMode('batch');
      fixture.detectChanges();
      const bytes = new TextEncoder().encode('to someone else');
      const file = new File([bytes], 'gift.txt', { type: 'text/plain' });
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer.slice(0) });
      const input = q('[data-testid="inscribe-batch-input"]');
      if (!(input instanceof HTMLInputElement)) { throw new Error('batch input not rendered'); }
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change'));
      await settle(() => fixture.detectChanges(), () => component.batchFiles.length === 1);
      component.setBatchEntryDestination(0, FOREIGN);
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.consentRequests().length === 1);
    }

    it('one checkbox, unticked, the SDK reinscription statement word for word, before the disabled button', async () => {
      await bootForeignBatch();
      const [request] = component.consentRequests();
      expect(request.reinscription).not.toBeNull();
      const statements = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="inscribe-consent-0"] [data-testid="inscribe-consent-statement"]')).map((e) => textOf(e));
      expect(statements).toEqual(request.statements);
      expect(statements).toEqual([`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(INSCRIPTION_ID)}, and both go to the recipient (${FOREIGN}).`]);
      expect(q('[data-testid="inscribe-consent-0"] [data-testid="asset-list"] li a')?.getAttribute('title')).toBe(INSCRIPTION_ID);
      expect((q('[data-testid="inscribe-consent-check-0"]') as HTMLInputElement).checked).toBe(false);
      expect(component.landingInfo()).toEqual([]);
      expect(inscribeButton().disabled).toBe(true);
      const consent = q('[data-testid="inscribe-consent"]');
      expect(consent && (consent.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    });

    it('ticking it lets the button on', async () => {
      await bootForeignBatch();
      (q('[data-testid="inscribe-consent-check-0"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => !component.repricing() && !inscribeButton().disabled);
      expect(inscribeButton().disabled).toBe(false);
    });
  });

  describe('asset-notice proceeds: Inscribe spends the coin the notice names', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    // The harness serves no package endpoint, so the flow ends at the
    // transport's first request; the pin is the coin the wallet signs away.
    it('a separate-address wallet whose only covering coin carries a named inscription signs a commit funded by that coin', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="funding-asset-notice"]'))).toContain(INSCRIPTION_LINE);

      await settle(() => fixture.detectChanges(), () => !component.repricing());

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));

      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(coin)]);
    });
  });
  // SEAM (load-bearing, do not delete as redundant): the coin card's fee is
  // the SDK's candidateFees row, the fee the wallet then signs. The commit the
  // wallet signs spends the coin, returns change to the payment address and
  // funds the reveal; whatever is neither change nor the inscription's postage
  // is the network fee of the two transactions together.
  // SEAM (load-bearing): the cost line's lead, its Details toggle, the toggle's
  // accessible name, the Paid from link and the coin list heading are the SDK's COST_LINE_LABELS, the same words cat21.space, cubes and cat21-wallet show.
  describe('cost line labels', () => {
    it('leads the cost line with COST_LINE_LABELS.pay and names the toggle COST_LINE_LABELS.details, its accessible name COST_LINE_LABELS.payDetailsAria', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      expect(textOf(q('[data-testid="cost-price"] .mint-nw'))?.startsWith(`${COST_LINE_LABELS.pay} `)).toBe(true);
      expect(textOf(q('[data-testid="inscribe-cost-details"] > summary'))).toBe(COST_LINE_LABELS.details);
      expect(q('[data-testid="inscribe-cost-details"] > summary')?.getAttribute('aria-label')).toBe(COST_LINE_LABELS.payDetailsAria);
      expect([COST_LINE_LABELS.pay, COST_LINE_LABELS.details, COST_LINE_LABELS.payDetailsAria]).toEqual(['You pay', 'Details', 'Cost details']);
    });

    it('names the Paid from link COST_LINE_LABELS.changeCoin and the coin list it opens COST_LINE_LABELS.payFromHeading', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      q('[data-testid="inscribe-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      // boot() leaves the coin list open, so the link first closes it and then reopens it.
      const link = (): HTMLButtonElement | null => q('[data-testid="coin-list-toggle"]') as HTMLButtonElement | null;
      const heading = (): HTMLElement | null => q('[data-testid="coin-list-title"]');
      expect(textOf(heading())).toBe(COST_LINE_LABELS.payFromHeading);
      expect(textOf(link())).toBe(COST_LINE_LABELS.changeCoin);
      link()?.click();
      fixture.detectChanges();
      expect(heading()).toBeNull();
      expect(textOf(link())).toBe(COST_LINE_LABELS.changeCoin);
      link()?.click();
      await settle(() => fixture.detectChanges(), () => heading() !== null);
      expect(textOf(heading())).toBe(COST_LINE_LABELS.payFromHeading);
      // The link keeps its label while the list is open.
      expect(textOf(link())).toBe(COST_LINE_LABELS.changeCoin);
      expect([COST_LINE_LABELS.changeCoin, COST_LINE_LABELS.payFromHeading]).toEqual(['Change', 'Pay from']);
    });
  });

  // SEAM (load-bearing): the Details rows are named by the SDK's LEDGER_LABELS;
  // an inscribe shows its two transactions as Commit and Reveal.
  describe('ledger labels', () => {
    it('names every Details row with the SDK\'s LEDGER_LABELS', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      q('[data-testid="inscribe-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.mint-ledger > .mint-ledger-row:not(.mint-ledger-part) > span:first-child, .mint-ledger > .mint-ledger-full > span:first-child')).map((c) => textOf(c));
      expect(labels).toEqual([LEDGER_LABELS.commit, LEDGER_LABELS.reveal, LEDGER_LABELS.newAsset('inscription'), LEDGER_LABELS.change, LEDGER_LABELS.paidFrom]);
      expect(labels).toEqual(['Commit', 'Reveal', 'Your new inscription', 'Change back to you', 'Paid from']);
    });
  });

  // SEAM (load-bearing): change below the dust floor stays with the miners,
  // and Details names that row with the SDK's LEDGER_LABELS.leftoverToMiners.
  // The coin is the SDK's own total for a large coin plus one sat, so its
  // change cannot clear the dust floor; no amount here is typed in.
  describe('change below dust', () => {
    it('shows the leftover row with the SDK\'s label and amount, and no change row', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const large = component.costView();
      expect(large?.changeSats).toBeGreaterThan(0);
      const total = large?.totalSats ?? 0;
      fixture.destroy();
      TestBed.resetTestingModule();

      await boot(separateAddressLeatherWallet(), electrsUtxo('f', total + 1), cleanOutputFixture());
      const cost = component.costView();
      expect(cost?.changeSats).toBeNull();
      expect(component.activeLeftoverSats()).toBeGreaterThan(0);
      q('[data-testid="inscribe-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      expect(q('[data-testid="inscribe-change"]')).toBeNull();
      // FORM-CONCEPT afbbcac: the leftover is part of the commit fee, so it is
      // an indented part row right under Commit, and the main rows add up to
      // "You pay" without counting it twice.
      const leftover = q('[data-testid="inscribe-leftover"]');
      expect(leftover?.classList.contains('mint-ledger-part')).toBe(true);
      const cells = Array.from(leftover?.children ?? []).map((c) => textOf(c));
      expect(cells[0]).toBe(LEDGER_LABELS.leftoverToMiners);
      expect(cells[0]).toBe('Leftover to the miners');
      expect(cells[1]).toBe(`${formatSats(component.activeLeftoverSats()).replace(/\s+/g, ' ')} sats`);
      const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.mint-ledger > .mint-ledger-row'));
      expect(textOf(rows[rows.indexOf(leftover as Element) - 1]?.firstElementChild ?? null)).toBe(LEDGER_LABELS.commit);
      const sats = (el: Element): number => Number(textOf(el.children[1]).replace(/ sats$/, '').replace(/\s/g, ''));
      const mainSum = rows.filter((r) => !r.classList.contains('mint-ledger-part')).reduce((sum, r) => sum + sats(r), 0);
      expect(mainSum).toBe(cost?.totalSats);
      expect(textOf(q('[data-testid="cost-price"]'))).toMatch(new RegExp(`^You pay ${formatSats(mainSum).replace(/\s+/g, ' ')} sats`));
    });

    // The leftover is what the commit pays beyond the rate at the size built
    // (ordpool-sdk b41e0d9): the signed commit's fee minus feeSatsAtRate of
    // its vsize. The card's fee is everything the coin does not keep as
    // postage, since nothing comes back.
    describe('against the signed commit', () => {
      let leather: ReturnType<typeof installLeatherSigner>;
      afterEach(() => leather.uninstall());

      it('the leftover row and the card are the signed commit fee over the rate, the card fee is the coin minus the postage', async () => {
        leather = installLeatherSigner();
        await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
        const total = component.costView()?.totalSats ?? 0;
        fixture.destroy();
        TestBed.resetTestingModule();

        const wallet = separateAddressLeatherWallet();
        const coin = electrsUtxo('f', total + 1);
        await boot(wallet, coin, cleanOutputFixture());
        const cost = component.costView();
        if (!cost) { throw new Error('no cost view'); }
        // "Fee N sat, including M sat of change too small to send back"
        const line = textOf(q('[data-testid="utxo-row-fee"]')).match(/^Fee ([\d\s]+) sats, including ([\d\s]+) sats of change too small to send back$/);
        if (!line) { throw new Error(`fee line: ${textOf(q('[data-testid="utxo-row-fee"]'))}`); }
        const [cardFee, cardLeftover] = [line[1], line[2]].map((n) => Number(n.replace(/\s/g, '')));
        expect(cardFee).toBe(coin.value - cost.postageSats);

        inscribeButton().click();
        await settle(() => fixture.detectChanges(), () => leather.requests.length > 0);
        const commit = leather.requests[0].psbt;
        let outputs = 0n;
        for (let i = 0; i < commit.outputsLength; i++) {
          const out = commit.getOutput(i);
          expect(out.script && btc.Address(toScureNetwork(HARNESS_NETWORK)).encode(btc.OutScript.decode(out.script))).not.toBe(wallet.paymentAddress);
          outputs += out.amount ?? 0n;
        }
        const commitFee = Number(BigInt(coin.value) - outputs);
        expect(commitFee).toBe(cost.commitFeeSats);
        const leftover = commitFee - feeSatsAtRate(cost.commitVsize, component.verdictFeeRate() ?? 0);
        expect(leftover).toBeGreaterThan(0);
        expect(component.activeLeftoverSats()).toBe(leftover);
        expect(cardLeftover).toBe(leftover);
      });
    });
  });

  // SEAM (load-bearing): the leftover row reads the orchestrator snapshot's
  // resolvedAbsorbedSubDustSats. On top of the real SDK's snapshot (a coin
  // that pays the rate, so its preview says 0) only that field is set, to a
  // figure nothing else carries, so the row proves which field it renders.
  describe('leftover from the snapshot', () => {
    it('renders resolvedAbsorbedSubDustSats under Commit', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const snap = (component as unknown as { snap: WritableSignal<InscribeSnapshot> }).snap;
      expect(snap().resolvedAbsorbedSubDustSats).toBe(0);
      snap.set({ ...snap(), resolvedAbsorbedSubDustSats: 321 });
      fixture.detectChanges();
      q('[data-testid="inscribe-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      const row = q('[data-testid="inscribe-leftover"]');
      expect(Array.from(row?.children ?? []).slice(0, 2).map((c) => textOf(c))).toEqual([LEDGER_LABELS.leftoverToMiners, '321 sats']);
    });
  });

  // FORM-CONCEPT: a "0 sat" row is never rendered. With change and leftover
  // both 0, Details shows neither row. The change comes from the cost view,
  // so the test sets it to 0 on the SDK's own view; the leftover is the
  // snapshot's, which is 0 for a coin that pays the rate.
  describe('no 0 sat row', () => {
    it('shows neither the change nor the leftover row when both are 0', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const real = component.costView();
      if (!real) { throw new Error('no cost view'); }
      q('[data-testid="inscribe-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      expect(textOf(q('[data-testid="inscribe-change"]'))).toContain(LEDGER_LABELS.change);

      jest.spyOn(component, 'costView').mockReturnValue({ ...real, changeSats: 0 });
      expect(component.activeLeftoverSats()).toBe(0);
      (component as unknown as { cd: { markForCheck(): void } }).cd.markForCheck();
      fixture.detectChanges();
      expect(q('[data-testid="inscribe-change"]')).toBeNull();
      expect(q('[data-testid="inscribe-leftover"]')).toBeNull();
    });
  });

  // The fee field's first value never lands under the cursor (cat21.space saw
  // "100" become "5100" sat/vB): a recommendation arriving while the field
  // has focus waits for the blur, and a rate typed meanwhile stays.
  describe('the fee seed', () => {
    const feeInput = (): HTMLInputElement => {
      const el = q('[data-testid="inscribe-fee-rate"]');
      if (!(el instanceof HTMLInputElement)) { throw new Error('fee field not rendered'); }
      return el;
    };

    it('waits while the field has focus and seeds on blur', async () => {
      const feed = new Subject<ReturnType<typeof recommendedFeesFixture>>();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture(), undefined, undefined, feed, false);
      const fx = recommendedFeesFixture();
      feeInput().dispatchEvent(new Event('focus'));
      feed.next(fx);
      expect(component.feeRateDisplay).not.toBe(String(fx.fastestFee));
      feeInput().dispatchEvent(new Event('blur'));
      expect(component.cfeeRate.value).toBe(fx.fastestFee);
    });

    it('keeps a rate typed while the recommendation arrives', async () => {
      const feed = new Subject<ReturnType<typeof recommendedFeesFixture>>();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture(), undefined, undefined, feed, false);
      const input = feeInput();
      input.dispatchEvent(new Event('focus'));
      input.value = '100';
      input.dispatchEvent(new Event('input'));
      feed.next(recommendedFeesFixture());
      input.dispatchEvent(new Event('blur'));
      expect(component.cfeeRate.value).toBe(100);
      expect(component.feeRateDisplay).toBe('100');
    });
  });

  describe('the card fee is the fee signed', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('Fee N sat on the spent coin\'s card equals the coin minus change minus postage of the signed commit', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('e', COVERING_SCANNED);
      const wallet = separateAddressLeatherWallet();
      await boot(wallet, coin, cleanOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      component.openCoinList();
      fixture.detectChanges();
      const cardFee = Number(textOf(q('[data-testid="utxo-row-fee"]')).replace(/^Fee /, '').replace(/ sats$/, '').replace(/\s/g, ''));
      expect(cardFee).toBeGreaterThan(0);

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => leather.requests.length > 0);
      const commit = leather.requests[0].psbt;
      let change = 0n;
      for (let i = 0; i < commit.outputsLength; i++) {
        const out = commit.getOutput(i);
        if (out.script && btc.Address(toScureNetwork(HARNESS_NETWORK)).encode(btc.OutScript.decode(out.script)) === wallet.paymentAddress) { change += out.amount ?? 0n; }
      }
      const postage = BigInt(component.postageControl.value);
      expect(Number(BigInt(coin.value) - change - postage)).toBe(cardFee);
    });
  });

  // A click at a fractional rate reaches the wallet's signature: nothing between
  // the click and mint() touches an input, which would mark the preview stale
  // and make the SDK refuse every click (preview-stale).
  describe('a normal inscribe at 1.5 sat/vB', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('reaches the signature with the coin the preview names', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('e', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, cleanOutputFixture());
      component.onFeeRateInput('1.5');
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.verdictFeeRate() === 1.5);

      // The harness serves no package endpoint, so the flow ends after the
      // signature; a stale-preview refusal would come before it.
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => leather.requests.length > 0 || component.mintError() !== '');
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(coin)]);
    });
  });

  // The picker row names each flagged asset by the identifier its owner knows
  // and links where it resolves (audit F2, FAMILY_UX): cats by a count plus
  // their cat21.space sat page, a rare sat by its sat number linked the same way.
  // The expected sat numbers are read off the SDK fixtures, never retyped.
  describe('the picker row links what a flagged coin carries', () => {
    // cat21-ord's record of a cat gives its number and its position alike: a
    // cat whose record is not found has neither (ordpool-sdk 81413261), so its
    // count stands as plain text, linked nowhere.
    it('a cat coin whose number is unknown keeps the count, linked nowhere, since its sat is not known either', async () => {
      await boot(oneAddressWallet(), electrsUtxo('d', COVERING_SCANNED), catOutputFixture());
      const row = q('[data-testid="utxo-row-assets"]');
      expect(textOf(row)).toBe('A cat, number unknown');
      expect(row?.querySelector('a')).toBeNull();
      expect(q('[data-testid="utxo-cat-sat-link"]')).toBeNull();
    });

    // A ContentScanPort may answer a cat's sat with no number (ports.ts
    // UtxoAssetDetail.catSat); the real scanner never does, so the picker row,
    // which reads the scanner, has no link. The warning, which reads the
    // port, links that sat, and the sat is compared with null, so sat 0 links too.
    it('a cat on sat 0 from the content-scan port is linked to its sat page in the warning', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      const port: ContentScanPort = {
        classify: async () => ({
          verdict: 'has-assets',
          assets: { inscriptionIds: [], runeNames: [], catIds: [parseCatId('c'.repeat(64))], cats: [{ catId: parseCatId('c'.repeat(64)), number: null, sat: 0 }], catSat: 0, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, runeBalances: null },
        }),
      };
      await boot(oneAddressWallet(), coin, catOutputFixture(), port);
      const link = q('[data-testid="funding-warning-assets"] a');
      expect(link?.getAttribute('href')).toBe(cat21SatUrl(0));
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener');
    });

    it('a cat coin whose number cat21-ord answers names the cat "Cat #N", linked to its cat21.space page, cat #0 included', async () => {
      const scan = catOutputFixture();
      const catId = scan.cat21Ord.cats[0];
      await boot(oneAddressWallet(), electrsUtxo('d', COVERING_SCANNED), scan, undefined, new Map([[catId, 0]]));
      const link = q('[data-testid="utxo-cat-link"]');
      expect(link?.getAttribute('href')).toBe(cat21CatUrl(0));
      expect(textOf(link)).toBe('Cat #0');
      expect(link?.getAttribute('rel')).toBe('noopener');
      expect(q('[data-testid="utxo-cat-sat-link"]')).toBeNull();
      expect(textOf(q('[data-testid="funding-warning-assets"]'))).toBe('Cat #0');
    });

    it('a rare-sat coin links the sat by its number', async () => {
      const scan = rareSatOutputFixture();
      await boot(oneAddressWallet(), electrsUtxo('e', COVERING_SCANNED), scan);
      const sat = scan.ord.sat_ranges[0][0];
      const link = q('[data-testid="utxo-rare-sat-link"]');
      expect(link?.getAttribute('href')).toBe(cat21SatUrl(sat));
      expect(textOf(link)).toMatch(/^Rare sat\b.*\bblock \d+$/);
      expect(link?.getAttribute('title')).toContain(String(sat));
      expect(link?.getAttribute('rel')).toBe('noopener');
    });
  });
  // A wallet that no longer knows this site is gone from the page the moment
  // it says so. The sentence that tells why has to outlast it.
  describe('a wallet that no longer knows this site', () => {
    let cat21: ReturnType<typeof installRefusingCat21Wallet>;
    afterEach(() => cat21.uninstall());

    /** One click on the button, answered by the wallet with `code`. */
    async function refusedWith(code: number): Promise<void> {
      cat21 = installRefusingCat21Wallet(code);
      await boot(separateAddressCat21Wallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => q('[data-testid="inscribe-error-message"]') !== null);
      expect(cat21.asked).toEqual(['signPsbt']);
      expect(net.broadcasts).toEqual([]);
    }

    it('is forgotten, and its sentence stays above the connect button', async () => {
      await refusedWith(16);
      expect(TestBed.inject(WalletService).connectedWallet$.getValue()).toBeNull();
      expect(q('[data-testid="inscribe-btn"]')).toBeNull();
      const connect = q('[data-testid="connect-wallet-trigger"]');
      const sentence = q('[data-testid="inscribe-error-message"]');
      expect(textOf(connect)).toBe('Connect a wallet');
      expect(textOf(sentence)).toBe('Your wallet is not connected to this site any more. Connect it and try again.');
      expect(sentence && connect && (sentence.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    });

    it('any other refusal leaves the wallet connected and the button in place', async () => {
      await refusedWith(4001);
      expect(TestBed.inject(WalletService).connectedWallet$.getValue()).toEqual(separateAddressCat21Wallet());
      expect(q('[data-testid="inscribe-btn"]')).not.toBeNull();
      expect(textOf(q('[data-testid="inscribe-error-message"]'))).not.toMatch(/not connected|words for developers/);
    });
  });

  // A coin that cannot pay stays listed with its reason. The reason is a
  // sentence for the person at every size, below the inscription's own output
  // too, where building with the coin fails before any fee is counted.
  describe('coins too small to inscribe with', () => {
    it.each([330, 546, 600, 700])('a coin of %p sats says so in words, its amount with its value', async (value) => {
      await boot(separateAddressWallet(), [[electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture()], [electrsUtxo('9', value), cleanOutputFixture()]], null);
      conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
      fixture.detectChanges();
      const rate = component.cfeeRate.value;
      expect(textOf(q('[data-testid="utxo-cant-fund"]'))).toBe(`Can\u2019t be picked: too small at ${rate} sat/vB.`);
      const card = q('[data-testid="utxo-cant-fund"]')?.closest('[data-testid="utxo-row"]');
      expect(card?.querySelector('[data-testid="utxo-row-amount"]')?.textContent).toBe(`${formatSatAmount(value)}\u00a0(${fiatOf({ currency: 'USD', rate: 50_000 }, value)})`);
      expect(card?.textContent).not.toMatch(/=|Error|insufficient/i);
    });
  });

  // An index lists a spent coin as free until it has read the transaction that
  // spends it. The page knows better (ordpool-sdk own-spends.ts), and keeps
  // knowing it from one inscription to the next.
  describe('a second inscription right after the first', () => {
    const WAIT = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    const signedCoins = (): string[] => leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex));

    /** One inscription from the click to the success panel. */
    async function send(): Promise<void> {
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintSuccess() !== null && component.mintSuccess() !== undefined || component.mintError() !== '');
      expect(component.mintError()).toBe('');
    }

    /** The success panel's button, then the form again with its funding settled. */
    async function startAgain(): Promise<void> {
      const again = q('[data-testid="inscribe-another"]');
      if (!again) { throw new Error('no way to inscribe again'); }
      again.click();
      fixture.detectChanges();
      pickFile();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && !component.utxoLoading() && !component.repricing());
    }

    it('spends the other coin, although the index still lists the first as free', async () => {
      leather = installLeatherSigner();
      const first = electrsUtxo('e', COVERING_SCANNED);
      const second = electrsUtxo('f', COVERING_SCANNED + 5_000);
      await boot(separateAddressLeatherWallet(), [[first, cleanOutputFixture()], [second, cleanOutputFixture()]], null);
      net.takesPackages = true;
      await send();
      expect(signedCoins()).toEqual([outpointOf(first)]);

      await startAgain();
      expect(component.resolvedFundingCoin()).toMatchObject({ txid: second.txid, vout: second.vout });
      await send();
      expect(signedCoins()).toEqual([outpointOf(first), outpointOf(second)]);
      expect(net.packages).toHaveLength(2);
    });

    // The coin is gone and the node does not know the commit: it may be the
    // person's own, sent from the wallet. A second click must stand beside that sentence.
    it('when nobody can tell whether the commit is out, the sentence stays beside the button when the fee rate changes', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.takesPackages = true;
      net.commitRefusal = 'bad-txns-inputs-missingorspent';
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintError() !== '');
      const told = textOf(q('[data-testid="inscribe-error-message"]'));
      expect(told).toBe('The coin that pays for this is already spent. If you sent the first transaction from your wallet, keep this page open or come back in this browser, so the second one can follow. If you did not, refresh your wallet and start again.');

      component.onFeeRateInput('9');
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      expect(textOf(q('[data-testid="inscribe-error-message"]'))).toBe(told);
      expect(inscribeButton().disabled).toBe(true);
      expect(net.packages).toHaveLength(0);
    });

    it('after "Start over" the same file says that it could be paid twice, and only the tick beside that lets it go', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.takesPackages = true;
      net.commitRefusal = 'bad-txns-inputs-missingorspent';
      expect(q('[data-testid="inscribe-repeat"]')).toBeNull();
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintError() !== '');
      // The form's own sentence comes first; the question belongs to the next attempt.
      expect(q('[data-testid="inscribe-repeat"]')).toBeNull();
      net.commitRefusal = null;

      (q('[data-testid="start-over"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(q('[data-testid="inscribe-repeat"]')).toBeNull();
      pickFile();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && !component.utxoLoading() && !component.repricing());
      expect(textOf(q('[data-testid="inscribe-repeat"]'))).toBe(`${REPEAT_INSCRIBE.file.warning} ${REPEAT_INSCRIBE.file.confirm}`);
      const tick = q('[data-testid="inscribe-repeat-check"]') as HTMLInputElement;
      expect(tick.checked).toBe(false);
      expect(inscribeButton().disabled).toBe(true);

      tick.click();
      fixture.detectChanges();
      expect(inscribeButton().disabled).toBe(false);
      tick.click();
      fixture.detectChanges();
      expect(inscribeButton().disabled).toBe(true);
      tick.click();
      fixture.detectChanges();
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => !!component.mintSuccess() || component.mintError() !== '');
      expect(component.mintError()).toBe('');
      expect(net.packages).toHaveLength(1);
    });

    it('refused for a low fee: a higher rate frees the button, and the second click sends', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.takesPackages = true;
      net.commitRefusal = 'min relay fee not met, 100 < 141';
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintError() !== '');
      expect(textOf(q('[data-testid="inscribe-error-message"]'))).toBe('The node would not accept these transactions because the fee rate is below what it accepts right now, so nothing was sent and your funds were not touched.');
      expect(net.packages).toHaveLength(0);
      // The same click would fail the same way.
      expect(inscribeButton().disabled).toBe(true);
      expect(q('[data-testid="start-over"]')).toBeNull();

      net.commitRefusal = null;
      component.onFeeRateInput('9');
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      expect(inscribeButton().disabled).toBe(false);
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => !!component.mintSuccess());
      expect(component.mintError()).toBe('');
      expect(net.packages).toHaveLength(1);
      expect(signedCoins()).toHaveLength(2);
    });

    it('waits for the block when no other coin covers it: the SDK\'s sentence, no address, the button closed', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.takesPackages = true;
      await send();
      await startAgain();
      expect(component.insufficientFunds()?.kind).toBe('waiting-for-block');
      expect(q('[data-testid="funding-insufficient-message"]')?.textContent).toBe(WAIT);
      expect(q('[data-testid="funding-insufficient-copy"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(true);
      expect(signedCoins()).toHaveLength(1);
    });

    // The change is listed before a block holds it, and ord reads no coin that
    // is in no block. The sentence stands instead of a warning about the coin.
    it('waits as well when the only coin is the change ord cannot read yet, without a warning about it', async () => {
      leather = installLeatherSigner();
      const wallet = separateAddressLeatherWallet();
      await boot(wallet, electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      net.takesPackages = true;
      await send();
      const sent = btc.Transaction.fromRaw(hex.decode(net.packages[0][0]));
      const change = { ...electrsUtxo('a', Number(sent.getOutput(sent.outputsLength - 1).amount)), txid: sent.id, vout: sent.outputsLength - 1 };
      net.utxosByAddress.set(wallet.paymentAddress, [change]);
      net.scans.set(outpointOf(change), 'ord-unavailable');

      await startAgain();
      expect(component.fundingStatus()).toBe('expert-required');
      expect(q('[data-testid="funding-insufficient-message"]')?.textContent).toBe(WAIT);
      expect(q('[data-testid="funding-warning"]')).toBeNull();
      expect(component.showCoinList()).toBe(false);
      expect(inscribeButton().disabled).toBe(true);
    });
  });

  // When no coin pays, the line is the SDK's sentence word for word, with the
  // amount its verdict was computed at. An empty fee field never reaches the
  // orchestrator, so the amount stays the one of the last valid rate and is
  // never a made-up one for "1 sat/vB" (audit N8).
  describe('no coin pays: the SDK\'s sentence with the amount and the address', () => {
    const shown = (): string => (q('[data-testid="funding-insufficient-message"]')?.textContent ?? '');
    const missing = () => {
      const m = component.insufficientFunds();
      if (!m) { throw new Error('nothing is missing'); }
      return m;
    };

    it('names what to send at the last valid rate, also after the fee field is cleared, and copies the address', async () => {
      const wallet = separateAddressWallet();
      await boot(wallet, electrsUtxo('9', 600), cleanOutputFixture());
      const atFirstRate = missing().requiredSats ?? 0;
      const fee = q('[data-testid="inscribe-fee-rate"]');
      if (!(fee instanceof HTMLInputElement)) { throw new Error('fee input not rendered'); }
      fee.value = '7';
      fee.dispatchEvent(new Event('input'));
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind === 'insufficient' && component.verdictFeeRate() === 7);

      const required = missing().requiredSats ?? 0;
      expect(required).not.toBe(atFirstRate);
      const sentence = `There is not enough bitcoin in your wallet to pay for this inscription at this fee rate. Send at least ${formatSatAmount(required)} to ${wallet.paymentAddress}, or lower the fee rate.`;
      expect(shown()).toBe(sentence);
      expect((q('[data-testid="funding-insufficient-copy"]') as unknown as { text: string }).text).toBe(wallet.paymentAddress);

      fee.value = '';
      fee.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(component.verdictFeeRate()).toBe(7);
      expect(shown()).toBe(sentence);
    });

    it('gives the amount its value in the visitor\'s currency as soon as there is a rate', async () => {
      await boot(separateAddressWallet(), electrsUtxo('9', 600), cleanOutputFixture());
      expect(shown()).toBe(missing().userMessage);
      conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
      fixture.detectChanges();
      const required = missing().requiredSats ?? 0;
      expect(shown()).toBe(missing().userMessage.replace(formatSatAmount(required), `${formatSatAmount(required)}\u00a0(${fiatOf({ currency: 'USD', rate: 50_000 }, required)})`));
      expect(shown()).toContain('($');
    });
  });

  // More assets of one kind than anyone reads by name: the line counts, and
  // the full list opens from it. Nobody can judge a coin by a bare number.
  describe('many-assets: the only covering coin carries twelve inscriptions', () => {
    const IDS = Array.from({ length: 12 }, (_, i) => i.toString(16).repeat(64) + 'i0');
    const manyInscriptions = (): CoinScan => {
      const one = leavingInscriptionFixture(IDS[0]);
      return { ...one, ord: { ...one.ord, inscriptions: [...IDS] } };
    };
    const listIn = (within: string): HTMLDetailsElement => {
      const d = q(`${within} [data-testid="asset-list"]`);
      if (!(d instanceof HTMLDetailsElement)) { throw new Error(`no openable list in ${within}`); }
      return d;
    };

    for (const layout of ['separate', 'one'] as const) {
      it(`blocks on a ${layout}-address wallet, counts them, and offers no second scan`, async () => {
        await boot(layout === 'one' ? oneAddressWallet() : separateAddressWallet(), electrsUtxo('a', COVERING_SCANNED), manyInscriptions());
        expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('many-assets');
        expect(textOf(listIn('[data-testid="funding-warning-assets"]').querySelector('summary'))).toBe('12 inscriptions');
        expect(q('[data-testid="funding-warning-retry"]')).toBeNull();
        expect(component.hasFundingSource()).toBe(false);
      });
    }

    it('the box and the coin card each open to all twelve, linked; both stay open when the page renders again, the card also through a new fee rate', async () => {
      await boot(separateAddressWallet(), electrsUtxo('a', COVERING_SCANNED), manyInscriptions());
      if (!component.showCoinList()) { component.openCoinList(); fixture.detectChanges(); }
      const places = ['[data-testid="funding-warning-assets"]', '[data-testid="utxo-row-assets"]'];
      for (const place of places) {
        const list = listIn(place);
        expect(list.open).toBe(false);
        expect(Array.from(list.querySelectorAll('li a')).map((a) => a.getAttribute('title'))).toEqual(IDS);
        list.open = true;
      }
      const before = places.map(listIn);
      fixture.detectChanges();
      places.forEach((place, i) => {
        expect(listIn(place) === before[i]).toBe(true);
        expect(listIn(place).open).toBe(true);
      });
      // A new rate takes the box away until its verdict is in; the card stays.
      component.onFeeRateInput('9');
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.verdictFeeRate() === 9 && component.fundingCta().kind === 'warning');
      expect(listIn(places[1]) === before[1]).toBe(true);
      expect(listIn(places[1]).open).toBe(true);
    });
  });

  // What the SDK's landing check found on a coin it read, as that coin's row
  // mark (`landingRefusal`), and the recommendation label it allows
  // (`recommendedUsable`): a coin refused outright is never "Recommended" or
  // "Best fit", even while it stays the recommendation for want of another.
  describe('row marks and the recommendation label, from the landing check', () => {
    const HARD = 'The coin paying for this inscription carries a cat whose number is not known, and it has no position on the coin, so it is not used.';
    const rowOf = (txid: string): HTMLElement => {
      const row = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-testid="utxo-row"]'))
        .find((r) => (r.querySelector('[data-testid="utxo-row-outpoint"]')?.getAttribute('title') ?? '').startsWith(txid));
      if (!row) { throw new Error(`no row for ${txid}`); }
      return row;
    };
    const badges = (row: HTMLElement): string[] => Array.from(row.querySelectorAll('[data-testid^="utxo-recommended"], [data-testid^="utxo-best-fit"]')).map((e) => textOf(e));

    it('the only covering coin, refused outright: no label on it, and its row carries the SDK sentence', async () => {
      const cat = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), cat, catOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind !== 'scanning' && q('[data-testid="utxo-landing-mark"]') !== null);
      const row = rowOf(cat.txid);
      expect(badges(row)).toEqual([]);
      const mark = row.querySelector('[data-testid="utxo-landing-mark"]');
      expect(textOf(mark)).toBe(HARD);
      expect(mark?.getAttribute('data-kind')).toBe('hard');
      expect(inscribeButton().disabled).toBe(true);
    });

    // Every sentence that counts has its list beside it, wherever the page
    // prints it. The snapshot is the orchestrator's own, with counted sentences
    // in the places it carries them.
    it('a counted sentence has its own list on the coin row, in the blocked reason and in both errors', async () => {
      const cat = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), cat, catOutputFixture());
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind !== 'scanning' && q('[data-testid="utxo-landing-mark"]') !== null);
      const counted = (digit: string, n: number) => ({
        userMessage: `This coin carries ${n} inscriptions.`,
        userMessageCounts: [{
          label: `${n} inscriptions`, kind: 'inscription' as const, complete: true,
          items: Array.from({ length: n }, (_, i) => { const id = `${digit.repeat(64)}i${i}`; return { kind: 'inscription' as const, id, name: `Inscription ${id}`, link: { kind: 'inscription' as const, ref: id } }; }),
        }],
      });
      const page = component as unknown as { snap: WritableSignal<InscribeSnapshot>; mintAttempted: boolean };
      const patch = (over: object): void => { page.snap.set({ ...page.snap(), ...over }); fixture.detectChanges(); };
      const listIn = (host: Element | null | undefined): string[] => [
        ...Array.from(host?.querySelectorAll('[data-testid="asset-list"] summary') ?? []).map((e) => textOf(e)),
        ...Array.from(host?.querySelectorAll('[data-testid="asset-list"] li a') ?? []).map((e) => e.getAttribute('href') ?? ''),
      ];
      const expected = (digit: string, n: number): string[] => [`${n} inscriptions`, ...namedAssetLines(counted(digit, n).userMessageCounts[0].items).map((l) => l.href ?? '')];

      const rec = page.snap().fundingRecommendation;
      const refusal = page.snap().actionInputRefusal;
      expect(refusal).not.toBeNull();
      patch({
        fundingRecommendation: { ...rec, candidates: rec.candidates.map((c) => ({ ...c, landingRefusal: c.landingRefusal ? { ...c.landingRefusal, ...counted('1', 11) } : c.landingRefusal })) },
        actionInputRefusal: { ...refusal, ...counted('2', 12) },
      });
      expect(listIn(rowOf(cat.txid).querySelector('[data-testid="utxo-landing-mark"]'))).toEqual(expected('1', 11));
      expect(listIn(q('[data-testid="inscribe-blocked-reason"]'))).toEqual(expected('2', 12));

      patch({ state: 'error', ...counted('3', 13) });
      expect(listIn(q('[data-testid="utxo-error"]')?.parentElement)).toEqual(expected('3', 13));
      // A click: the state goes through `minting` before the error.
      page.mintAttempted = true;
      patch({ state: 'minting' });
      patch({ state: 'error', ...counted('4', 14) });
      expect(listIn(q('[data-testid="inscribe-error-message"]')?.parentElement)).toEqual(expected('4', 14));
    });

    it('a refused coin passed over for another: the refused row carries the SDK sentence, the coin that pays keeps its label and no mark', async () => {
      const cat = electrsUtxo('d', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED + 5_000);
      await boot(separateAddressWallet(), [[cat, catOutputFixture()], [inscribed, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind !== 'scanning' && component.resolvedFundingCoin()?.txid === inscribed.txid);
      const refused = rowOf(cat.txid);
      expect(badges(refused)).toEqual([]);
      expect(textOf(refused.querySelector('[data-testid="utxo-landing-mark"]'))).toBe(HARD);
      const paying = rowOf(inscribed.txid);
      expect(badges(paying)).toEqual(['Best fit']);
      expect(paying.querySelector('[data-testid="utxo-landing-mark"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });

    // electrs still lists a coin in the UTXO read while its outspend answer says
    // a mempool transaction spends it: the SDK never uses it (`outpoint-spent`).
    it('a coin already spent: passed over for another with the SDK sentence on its row, and refused when picked by hand', async () => {
      const SPENT = 'This coin has already been spent, so it is not used.';
      const spent = electrsUtxo('d', COVERING_SCANNED);
      const unspent = electrsUtxo('a', COVERING_SCANNED + 5_000);
      await boot(separateAddressWallet(), [[spent, { ...leavingInscriptionFixture(`${'e'.repeat(64)}i0`), spentInMempool: true }], [unspent, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      await settle(() => fixture.detectChanges(), () => !component.repricing() && component.fundingCta().kind !== 'scanning' && component.resolvedFundingCoin()?.txid === unspent.txid);
      const mark = rowOf(spent.txid).querySelector('[data-testid="utxo-landing-mark"]');
      expect(textOf(mark)).toBe(SPENT);
      expect(mark?.getAttribute('data-kind')).toBe('hard');
      expect(badges(rowOf(spent.txid))).toEqual([]);
      expect(badges(rowOf(unspent.txid))).toEqual(['Best fit']);
      expect(inscribeButton().disabled).toBe(false);

      (rowOf(spent.txid).querySelector('[data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => q('[data-testid="inscribe-blocked-reason"]') !== null);
      expect(textOf(q('[data-testid="inscribe-blocked-reason"]'))).toBe(`${SPENT} Choose another coin`);
      expect(q('[data-testid*="-consent-check-"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(true);
    });
  });
});
