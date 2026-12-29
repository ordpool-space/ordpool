/**
 * @test-kind unit
 * Real:   Cat21MintComponent with its production template; ordpool-sdk loaded for real and wired the way app.module.ts wires it (Cat21MintOrchestrator, UtxoContentScanner, Cat21Service, Cat21ApiService, WalletService, recommendFunding, expertRequiredCause)
 * Faked:  fetch: electrs /api/address/:a/utxo (electrsConfirmedUtxoFixture, ordpool-sdk/testing, captured) and POST /api/tx (the txid as text, esplora API.md), ord and cat21-ord /output (the SDK's inscribedOutputFixture / cleanOutputFixture, or HTTP 503 for a failed scan); WalletService storage (a persisted LAST_CONNECTED_WALLET); Leather's window.LeatherProvider signPsbt (the { result: { hex } } shape the SDK's Leather signer reads, signing with the harness key); StateService.recommendedFees$ (the websocket feed) -> recommendedFeesFixture (ordpool-sdk); the `fundingContentScan` port, in the unnamed-assets cases only, answering the bare 'has-assets' a ContentScanPort may return (ports.ts UtxoClassification) and the real scanner never does; mempool's SeoService and relativeUrl pipe (upstream, not read by the funding panel)
 * Proves: the expert-required warning says which of the SDK's three causes blocks the mint while the CTA stays disabled; the recommended badge and the total line appear only for a recommendation the mint may spend; on asset-notice, Mint spends the recommended asset coin the notice names
 */
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import * as fs from 'fs';
import * as path from 'path';
import { of } from 'rxjs';

import { MintSnapshot, namedAssetLines, ContentScanPort, coinsUnavailableFailure, describeTxFailure, singleAddressCaveat, TxnOutput, WalletInfo, WalletService, shortenIdentifier, formatFiatAmount, formatSatAmount, formatSats, LEDGER_LABELS, COST_LINE_LABELS, feeSatsAtRate, parseCatId } from 'ordpool-sdk';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
/** cat21.space's page for a sat and for a cat, where the SDK's card and notice link them. */
const cat21SatUrl = (sat: number | string): string => `https://cat21.space/sat/${sat}`;
const cat21CatUrl = (catNumber: number): string => `https://cat21.space/cat/${catNumber}`;

import { fundingContentScan } from '@app/services/ordinals/sdk-tokens';
import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import { fiatOf } from '../calm-form';
import {
  CoinScan, electrsUtxo, FakeNetwork, inputOutpoint, installLeatherSigner, installRefusingCat21Wallet, oneAddressWallet, outpointOf, sdkProviders,
  separateAddressCat21Wallet, separateAddressLeatherWallet, separateAddressWallet, settle, textOf,
  leavingInscriptionFixture,
} from '../funding-panel.spec-harness';
import { Cat21MintComponent } from './cat21-mint.component';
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
/** The SDK's userMessage and statement for a funding coin whose first sat, where the new cat lands, could not be read (ordpool-sdk 2a9bbf1). */
const UNCHECKED_LANDING_LEAD = 'The coin paying for this mint could not be checked for what sits on the sat the new cat goes onto. Confirm it below to use this coin.';
/** The SDK's userMessage for a funding coin with a cat it cannot place (ordpool-sdk 2a9bbf1). */
const CAT_ON_LANDING_SAT_REFUSAL = 'The coin paying for this mint carries a cat whose number is not known, and it has no position on the coin, so it is not used.';
const UNCHECKED_FEE_STATEMENT = 'I know that the contents of this coin could not be checked, and whatever is on it goes to the miner as fee, where it is lost.';
/** The SDK's userMessage and statement for a funding coin whose scan named an inscription but whose read could not say on which sat (ordpool-sdk 2a9bbf1, `funding-sat-position-unknown`). */
const positionUnknownLead = (id: string): string => `The coin paying for this mint carries Inscription ${shortenIdentifier(id)}, but on which of its sats could not be checked. Confirm it below to use this coin.`;
const positionUnknownStatement = (id: string): string => `I know that this coin carries Inscription ${shortenIdentifier(id)}, but not on which of its sats, so the new cat may go onto it, and it goes to the miner as fee, where it is lost.`;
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

/**
 * The cost line for a priced coin: the SDK's simulation in sats and vB. The
 * fiat half shows only with a live rate, and this harness has none.
 */
const TOTAL_LINE = /^You pay [\d ]+ sats [\d ]+ vB$/;

/** Covers the mint at the fixture's fee rate, and is at or below the auto-scan ceiling, so the row is scanned too. */
const COVERING_SCANNED = 20_000;
/** Covers the mint and is above the auto-scan ceiling, so only the funding port classifies it. */
const COVERING_UNSCANNED = 60_000;

// These specs run the real ordpool-sdk through many event-loop turns per
// test; on a loaded machine one hook can need more than Jest's default 5 s,
// and a hook that times out keeps running into the next test.
jest.setTimeout(30_000);

describe('Cat21MintComponent funding causes (real ordpool-sdk)', () => {
  let net: FakeNetwork;
  let fixture: ComponentFixture<Cat21MintComponent>;
  let component: Cat21MintComponent;
  const realFetch = globalThis.fetch;

  afterEach(() => {
    fixture?.destroy();
    globalThis.fetch = realFetch;
  });

  /**
   * Boot the page for `wallet` holding one `coin` whose two `/output` reads
   * answer `scan`, registered before the page reads anything, and settle the
   * funding panel past scanning. `scanPort` replaces the orchestrator's
   * funding port for the unnamed-assets cases.
   */
  /** The live rates and the visitor's currency the StateService stub answers. */
  let conversions: Record<string, number> | null = null;
  let fiatCurrency = 'USD';
  afterEach(() => { conversions = null; fiatCurrency = 'USD'; });

  async function boot(wallet: WalletInfo, coin: TxnOutput | ReadonlyArray<readonly [TxnOutput, CoinScan | null]>, scan: CoinScan | null, scanPort?: ContentScanPort, catNumbers?: ReadonlyMap<string, number>, utxoReadStatus?: number): Promise<void> {
    net = new FakeNetwork();
    // `coin` may also be several coins, each with its own scan answer (`scan` is then ignored).
    const held = 'txid' in coin ? [[coin, scan] as const] : coin;
    net.utxosByAddress.set(wallet.paymentAddress, held.map(([c]) => c));
    if (utxoReadStatus !== undefined) { net.utxoReadStatus = utxoReadStatus; }
    held.forEach(([c, s]) => { if (s) { net.scans.set(outpointOf(c), s); } });
    catNumbers?.forEach((number, id) => net.catNumbers.set(id, number));
    net.install();
    TestBed.configureTestingModule({
      declarations: [Cat21MintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent],
      imports: [...ORDPOOL_FORMAT_PIPES, CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        ...sdkProviders(wallet),
        ...(scanPort ? [{ provide: fundingContentScan, useValue: scanPort }] : []),
        { provide: StateService, useValue: { recommendedFees$: of(recommendedFeesFixture()), conversions$: of(conversions), fiatCurrency$: of(fiatCurrency) } },
        { provide: SeoService, useValue: { setTitle: () => undefined, setDescription: () => undefined } },
      ],
    }).overrideComponent(Cat21MintComponent, {
      set: { template: fs.readFileSync(path.join(__dirname, 'cat21-mint.component.html'), 'utf8') },
    });
    fixture = TestBed.createComponent(Cat21MintComponent);
    component = fixture.componentInstance;
    await settle(() => fixture.detectChanges(), () => (component.fundingCta().kind !== 'scanning' && !component.utxoLoading()) || component.utxoError() !== '');
    // The coin cards render once the list is open ("Change" in Details); the
    // row assertions below read them, so a null here is never a closed list.
    component.openCoinList();
    fixture.detectChanges();
  }

  const q = (sel: string): HTMLElement | null => (fixture.nativeElement as HTMLElement).querySelector(sel);
  const mintButton = (): HTMLButtonElement => {
    const b = q('[data-testid="mint-cat-button"]');
    if (!(b instanceof HTMLButtonElement)) { throw new Error('mint button not rendered'); }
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

  describe('named-assets: a one-address wallet whose only covering coin carries a named inscription', () => {
    beforeEach(async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
    });

    it('renders the named-assets warning, naming the inscription, with the CTA disabled', () => {
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('named-assets');
      expect(textOf(warning)).toBe(NAMED_ASSETS_TEXT(ONE_ADDRESS_LINE));
      expect(mintButton().disabled).toBe(true);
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

    it('does not mark the blocked coin as recommended, nor price it as the total', () => {
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(q('[data-testid="mint-total-cost"]')).toBeNull();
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
      expect(mintButton().disabled).toBe(true);
    });

    it('keeps its word: after picking a coin of which one asset leaves, exactly that one has to be confirmed', async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), at([[INSCRIPTION_ID, 1000], [OTHER_ID, LAST_SAT]]));
      (q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.consentRequests().length > 0);
      const statements = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="mint-consent-statement"]')).map((e) => textOf(e));
      expect(statements).toEqual([`I know that Inscription ${shortenIdentifier(OTHER_ID)} goes to the miner as fee and is lost.`]);
      expect(q('[data-testid="mint-consent-0"] [data-testid="asset-list"] li a')?.getAttribute('title')).toBe(OTHER_ID);
      expect((q('[data-testid="mint-consent-check-0"]') as HTMLInputElement).checked).toBe(false);
      expect(q('[data-testid="mint-consent-check-1"]')).toBeNull();
      expect(mintButton().disabled).toBe(true);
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
      expect(mintButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan could not identify what the coin carries', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('assets that could not be named');
    });

    it('does not mark the blocked coin as recommended, nor price it as the total', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(q('[data-testid="mint-total-cost"]')).toBeNull();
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
      expect(mintButton().disabled).toBe(true);
    });

    it('renders the same warning on a one-address wallet', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(oneAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toBe(UNKNOWN_CONTENT_TEXT(ONE_ADDRESS_LINE));
      expect(mintButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan got no answer and offers the retry', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('could not be checked');
      expect(textOf(q('[data-testid="funding-warning-retry"]'))).toBe('Try again');
    });

    it('does not mark the blocked coin as recommended, nor price it as the total', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(q('[data-testid="mint-total-cost"]')).toBeNull();
      expect(textOf(q('[data-testid="utxo-row"][data-bucket="failed"]'))).toContain('What it carries could not be checked.');
    });

    it('Retry scan re-decides once ord answers: the coin is clean, recommended, priced, and the CTA enables', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      net.scans.set(outpointOf(coin), cleanOutputFixture());
      const retry = q('[data-testid="funding-warning-retry"]');
      if (!retry) { throw new Error('Retry scan not rendered in the warning'); }
      retry.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      expect(mintButton().disabled).toBe(false);
      expect(textOf(q('[data-testid="utxo-recommended"]'))).toBe('Recommended');
      expect(textOf(q('[data-testid="mint-total-cost"]'))).toMatch(TOTAL_LINE);
    });
  });

  describe('an actionable recommendation keeps its marker and its total', () => {
    it('auto: a clean covering coin is marked recommended and priced, CTA enabled, no warning', async () => {
      const coin = electrsUtxo('e', COVERING_SCANNED);
      await boot(oneAddressWallet(), coin, cleanOutputFixture());
      expect(component.fundingCta().kind).toBe('ready');
      expect(textOf(q('[data-testid="utxo-recommended"]'))).toBe('Recommended');
      expect(q('[data-testid="utxo-recommended"]')?.getAttribute('title'))
        .toBeNull(); // the badge is the SDK's word alone, no tooltip of the page's own
      expect(textOf(q('[data-testid="mint-total-cost"]'))).toMatch(TOTAL_LINE);
      expect(mintButton().disabled).toBe(false);
    });

    // A coin with assets is never "Recommended" (ordpool-sdk 5857c66): the
    // coin the flow would spend is marked "Best fit" in its place.
    it('asset-notice: a named-asset coin on a separate-address wallet is marked Best fit, never Recommended, and priced, CTA enabled', async () => {
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="utxo-best-fit-spent"]'))).toBe('Best fit');
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(textOf(q('[data-testid="mint-total-cost"]'))).toMatch(TOTAL_LINE);
      expect(mintButton().disabled).toBe(false);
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
      expect(mintButton().disabled).toBe(true);
      expect(warning.compareDocumentPosition(mintButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('picked by hand over a clean coin: asked first, then the notice names the inscription and says the rest could not be checked, before the button', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const incomplete = electrsUtxo('1', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [incomplete, incompleteScan()]], null);
      const radio = q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]');
      if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error('no pickable radio on the incomplete coin'); }
      radio.click();
      // The scan named the inscription, but with runes unread the read cannot say which sat it is on, so the SDK asks before this coin pays.
      await settle(() => fixture.detectChanges(), () => component.consentRequests().length === 1);
      expect(textOf(q('[data-testid="mint-consent-lead"]'))).toBe(positionUnknownLead(INCOMPLETE_INSCRIPTION));
      // The runes were not read, so a second statement under the same tick says that the named inscription may not be all.
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="mint-consent-0"] [data-testid="mint-consent-statement"]')).map((e) => textOf(e))).toEqual([positionUnknownStatement(INCOMPLETE_INSCRIPTION), UNCHECKED_FEE_STATEMENT]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(mintButton().disabled).toBe(true);
      (q('[data-testid="mint-consent-check-0"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'notice');
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the pick'); }
      expect(textOf(notice.querySelector('[data-testid="funding-notice-heading"]'))).toBe('This payment uses a coin whose contents could not be checked');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-assets"]'))).toBe(INCOMPLETE_TEXT);
      expect(mintButton().disabled).toBe(false);
      expect(notice.compareDocumentPosition(mintButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
      expect(mintButton().disabled).toBe(true);
    });
  });

  // A locked button without a reason is a dead end, so the two are pinned
  // together: whatever locks the choice of a coin, the warning above the button
  // says what the coin carries. It is the reason that is asserted, never the
  // lock alone.
  describe('locked always means: the warning is visible', () => {
    const expectLockedWithReason = (lines: ReadonlyArray<string>): void => {
      expect(component.fundingStatus()).toBe('expert-required');
      expect(mintButton().disabled).toBe(true);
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
      const { snap } = component as unknown as { snap: WritableSignal<MintSnapshot> };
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
      expect(box.compareDocumentPosition(mintButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    /** Pick the only coin; its contents are unchecked, so the request stands before the button first, then the notice after the tick. */
    const pickOnly = async (): Promise<void> => {
      const radio = q('[data-testid="utxo-row"] [data-testid="utxo-row-pick"]');
      if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error('no pickable radio'); }
      radio.click();
      await settle(() => fixture.detectChanges(), () => component.consentRequests().length === 1);
      expectBefore(q('[data-testid="mint-consent"]'));
      (q('[data-testid="mint-consent-check-0"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'notice');
    };

    it('asset-notice: a named inscription on a separate-address wallet', async () => {
      await boot(separateAddressWallet(), electrsUtxo('f', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expectBefore(q('[data-testid="funding-asset-notice"]'));
    });

    it('expert-required, named assets: a one-address wallet whose only coin carries an inscription', async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), leavingInscriptionFixture(INSCRIPTION_ID));
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('named-assets');
      expect(mintButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, failed: the only coin\'s scan got no answer', async () => {
      await boot(separateAddressWallet(), electrsUtxo('d', COVERING_SCANNED), 'ord-unavailable');
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(mintButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, unnamed: the port says has-assets and names nothing', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unnamed-assets');
      expect(mintButton().disabled).toBe(true);
      expectBefore(q('[data-testid="funding-warning"]'));
    });

    it('expert-required, incomplete: ord has not indexed the only coin yet', async () => {
      await boot(separateAddressWallet(), electrsUtxo('c', COVERING_SCANNED), notIndexedOutputFixture());
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(mintButton().disabled).toBe(true);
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
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'notice' || component.consentRequests().length > 0);
    }
    async function pickCoin(rowSelector: string): Promise<HTMLElement> {
      await pick(rowSelector);
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the pick'); }
      return notice;
    }

    /**
     * A coin whose contents could not be read: the sat the new cat lands on is
     * unchecked, so the SDK asks before the coin pays. Before the tick: its
     * sentence above one unticked checkbox, the button off, no notice, no
     * reload sentence. After the tick: the notice saying what could not be
     * checked.
     */
    async function pickUncheckedAndConfirm(rowSelector: string): Promise<HTMLElement> {
      await pick(rowSelector);
      expect(component.consentRequests().map((r) => [r.role, r.reason])).toEqual([['funding', 'funding-sat-unconfirmed']]);
      expect(textOf(q('[data-testid="mint-consent-lead"]'))).toBe(UNCHECKED_LANDING_LEAD);
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid^="mint-consent-check-"]').length).toBe(1);
      const box = q('[data-testid="mint-consent-check-0"]');
      if (!(box instanceof HTMLInputElement)) { throw new Error('no consent checkbox'); }
      expect(box.checked).toBe(false);
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="mint-consent-0"] [data-testid="mint-consent-statement"]')).map((e) => textOf(e)))
        .toEqual([UNCHECKED_FEE_STATEMENT]);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid="mint-blocked-reason"]')).toBeNull();
      expect(q('[data-testid="utxo-error"]')).toBeNull();
      expect(q('[data-testid="funding-scanning-reason"]')).toBeNull();
      expect(q('[data-testid="funding-refusal-choose-coin"]')).not.toBeNull();
      expect(mintButton().disabled).toBe(true);
      box.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'notice');
      const notice = q('[data-testid="funding-asset-notice"]');
      if (!notice) { throw new Error('no notice after the tick'); }
      return notice;
    }

    it('a coin whose scan failed: asked first, then "contents could not be checked", nothing named, Mint enabled', async () => {
      await boot(separateAddressWallet(), electrsUtxo('d', COVERING_SCANNED), 'ord-unavailable');
      const notice = await pickUncheckedAndConfirm('[data-testid="utxo-row"][data-bucket="failed"]');
      expect(textOf(notice)).toBe(`This payment uses a coin whose contents could not be checked ${UNKNOWN_SENTENCE} ${SEPARATE_LINE} Choose another coin`);
      expect(notice.querySelector('[data-testid="funding-notice-assets"]')).toBeNull();
      expect(mintButton().disabled).toBe(false);
    });

    it('a coin with assets the scan could not name: asked first, then "assets that could not be named", Mint enabled', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      const notice = await pickUncheckedAndConfirm('[data-testid="utxo-row"]');
      expect(textOf(notice)).toBe(`This payment uses a coin with assets that could not be named ${UNKNOWN_SENTENCE} ${ONE_ADDRESS_LINE} Choose another coin`);
      expect(mintButton().disabled).toBe(false);
    });

    it('a rune coin: the notice names the rune', async () => {
      await boot(oneAddressWallet(), electrsUtxo('9', COVERING_SCANNED), runeOutputFixture(RUNE_NAME));
      const notice = await pickCoin('[data-testid="utxo-row"][data-bucket="assets"]');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-heading"]'))).toBe('This payment uses a coin that carries assets');
      expect(textOf(notice.querySelector('[data-testid="funding-notice-assets"]'))).toBe(RUNE_LINE);
      expect(mintButton().disabled).toBe(false);
    });

    it('an inscription coin picked over a clean recommendation, its inscription on the landing sat: named once, as the SDK info line, and no notice', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [inscribed, inscribedOutputFixture(INSCRIPTION_ID)]], null);
      (q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.resolvedFundingCoin()?.txid === inscribed.txid && component.landingInfo().length === 1);
      // The new cat goes onto the inscribed sat, and both stay with the wallet:
      // the SDK says so once, and the notice that would say the inscription
      // leaves the coin is not there.
      expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="mint-landing-info-line"]')).map((e) => textOf(e)))
        .toEqual([`The new cat is minted on the sat of ${INSCRIPTION_LINE}. It is not lost: it stays yours and now also carries the new cat.`]);
      // Information, not a warning: no warning style around it, and not on the button.
      expect(q('[data-testid="mint-landing-info"]')?.closest('.mint-danger, .mint-attention, button')).toBeNull();
      expect(q('[data-testid="mint-landing-info"]')).not.toBeNull();
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
      expect(q('[data-testid^="mint-consent-check-"]')).toBeNull();
      expect(mintButton().disabled).toBe(false);
    });

    it('an inscription coin picked over a clean recommendation, its inscription off the landing sat: the notice names the inscription id', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [inscribed, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      expect(component.fundingCta().kind).toBe('ready');
      const notice = await pickCoin('[data-testid="utxo-row"][data-bucket="assets"]');
      expect(textOf(notice)).toBe(`This payment uses a coin that carries assets ${INSCRIPTION_LINE} ${HOME_SENTENCE} ${SEPARATE_LINE} Choose another coin`);
      expect(notice.querySelector('[data-testid="funding-notice-assets"] a')?.getAttribute('title')).toBe(INSCRIPTION_ID);
      expect(component.resolvedFundingCoin()?.txid).toBe(inscribed.txid);
      expect(mintButton().disabled).toBe(false);
    });

    // A cat on the funding coin whose position the scan does not give is
    // refused outright: no checkbox lifts it. The SDK's sentence says so before
    // the disabled button, and the coin list stays so another coin can be
    // chosen.
    it('a cat coin without a position picked over a clean recommendation: refused outright, the SDK sentence before the disabled button, the clean coin still pickable', async () => {
      const clean = electrsUtxo('e', COVERING_SCANNED);
      const cat = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), [[clean, cleanOutputFixture()], [cat, catOutputFixture()]], null);
      expect(component.fundingCta().kind).toBe('ready');
      (q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'blocked');
      expect(component.consentRequests()).toEqual([]);
      expect(q('[data-testid^="mint-consent-check-"]')).toBeNull();
      const reason = q('[data-testid="mint-blocked-reason"]');
      expect(textOf(reason)).toBe(`${CAT_ON_LANDING_SAT_REFUSAL} Choose another coin`);
      expect(reason && (reason.compareDocumentPosition(mintButton()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
      expect(q('[data-testid="funding-scanning-reason"]')).toBeNull();
      expect(q('[data-testid="utxo-error"]')).toBeNull();
      expect(component.resolvedFundingCoin()).toBeNull();
      expect(mintButton().disabled).toBe(true);
      // The reason line offers another coin; the rows are still there, and the clean coin pays.
      const other = q('[data-testid="mint-blocked-reason"] [data-testid="funding-refusal-choose-coin"]');
      if (!(other instanceof HTMLButtonElement)) { throw new Error('no "Choose another coin" beside the refusal'); }
      other.click();
      fixture.detectChanges();
      const cleanRadio = q(`[data-testid="utxo-row"][data-bucket="clean"] [data-testid="utxo-row-pick"]`);
      if (!(cleanRadio instanceof HTMLInputElement) || cleanRadio.disabled) { throw new Error('the clean coin is not pickable after the refusal'); }
      cleanRadio.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      expect(component.resolvedFundingCoin()?.txid).toBe(clean.txid);
      expect(q('[data-testid="mint-blocked-reason"]')).toBeNull();
      expect(mintButton().disabled).toBe(false);
    });
  });

  describe('asset-notice proceeds: Mint spends the coin the notice names', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('a separate-address wallet whose only covering coin carries a named inscription signs and broadcasts a mint spending that coin', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, leavingInscriptionFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="funding-asset-notice"]'))).toContain(INSCRIPTION_LINE);

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => net.broadcasts.length > 0 || component.mintCat21Error() !== '');

      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(coin)]);
      expect(net.broadcasts.length).toBe(1);
      const minted = btc.Transaction.fromRaw(hex.decode(net.broadcasts[0]));
      expect(`${hex.encode(minted.getInput(0).txid ?? new Uint8Array())}:${minted.getInput(0).index}`).toBe(outpointOf(coin));
      expect(minted.lockTime).toBe(21);
      await settle(() => fixture.detectChanges(), () => component.mintCat21Success() !== undefined);
      expect(component.mintCat21Success()).toEqual({ txId: minted.id });
      expect(textOf(q('[data-testid="mint-success"]'))).toContain('Your CAT-21 transaction has now been submitted to the mempool.');
    });
  });
  describe('a mint whose sending failed names its txid when the list below cannot', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    beforeEach(() => { localStorage.clear(); leather = installLeatherSigner(); });
    afterEach(() => { jest.restoreAllMocks(); leather.uninstall(); localStorage.clear(); });

    const UNSURE = 'The transaction may have been sent. Check your wallet activity before you try again.';
    const REFUSED = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';

    it.each<[string, { full: boolean; status: number; body: string }, { sentence: string; named: boolean; listed: number }]>([
      ['no clear answer, the browser has no room', { full: true, status: 502, body: 'no answer' }, { sentence: UNSURE, named: true, listed: 0 }],
      ['no clear answer, kept: the list names it', { full: false, status: 502, body: 'no answer' }, { sentence: UNSURE, named: false, listed: 1 }],
      ['refused for sure, the browser has no room', { full: true, status: 400, body: REFUSED }, { sentence: describeTxFailure(REFUSED).userMessage, named: false, listed: 0 }],
    ])('%s', async (_, { full, status, body }, { sentence, named, listed }) => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture());
      net.broadcastReject = body;
      net.broadcastRejectStatus = status;
      if (full) {
        const setItem = Storage.prototype.setItem;
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
          if (key.startsWith('ordpool-wallet-history-')) { throw new DOMException('full', 'QuotaExceededError'); }
          setItem.call(this, key, value);
        });
      }
      const reload = jest.spyOn(TestBed.inject(WalletHistoryService), 'attemptFailed');

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => reload.mock.calls.length > 0 && component.mintCat21Error() !== '');
      await reload.mock.results[0].value;
      await settle(() => fixture.detectChanges(), () => (q('[data-testid="mint-error-txid"]') !== null) === named);

      const { id } = btc.Transaction.fromRaw(hex.decode(net.broadcasts[0]));
      expect(textOf(q('[data-testid="mint-error"]'))).toBe(sentence);
      expect(q('[data-testid="mint-error-txid"] [title]')?.getAttribute('title') ?? null).toBe(named ? id : null);
      expect(textOf(q('[data-testid="mint-error-txid"]'))).toBe(named ? `Transaction ${shortenIdentifier(id)} Copy` : '');
      expect(TestBed.inject(WalletHistoryService).entries()).toHaveLength(listed);
      // The lookup that follows asks and sends nothing.
      await TestBed.inject(WalletHistoryService).sendMissing();
      expect(TestBed.inject(WalletHistoryService).findings()[id]).not.toBe('waiting');
      expect(net.broadcasts).toHaveLength(1);
      expect(q('[data-testid="mint-error-txid"] a')).toBeNull();
    });

    // The mint may be on its way, so a second click must stand beside the sentence that says so.
    it('no clear answer: the sentence stays beside the button when the fee rate changes', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture());
      net.broadcastReject = 'no answer';
      net.broadcastRejectStatus = 502;
      mintButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintCat21Error() !== '');

      component.onFeeRateInput('9');
      await settle(() => fixture.detectChanges(), () => component.verdictFeeRate() === 9 && component.fundingCta().kind !== 'scanning');
      expect(textOf(q('[data-testid="mint-error"]'))).toBe(UNSURE);
      expect(mintButton().disabled).toBe(true);
      expect(net.broadcasts).toHaveLength(1);
    });

    it('refused for a low fee: a higher rate frees the button, and the second click sends', async () => {
      await boot(separateAddressLeatherWallet(), electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture());
      net.broadcastReject = REFUSED;
      net.broadcastRejectStatus = 400;
      mintButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintCat21Error() !== '');
      expect(textOf(q('[data-testid="mint-error"]'))).toBe(describeTxFailure(REFUSED).userMessage);

      net.broadcastReject = null;
      component.onFeeRateInput('9');
      await settle(() => fixture.detectChanges(), () => component.verdictFeeRate() === 9 && component.fundingCta().kind !== 'scanning');
      expect(mintButton().disabled).toBe(false);
      mintButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintCat21Success() !== undefined);
      expect(net.broadcasts).toHaveLength(2);
      const [refused, sent] = net.broadcasts.map((raw) => btc.Transaction.fromRaw(hex.decode(raw)));
      expect(component.mintCat21Success()).toEqual({ txId: sent.id });
      // The same coin with less change: the higher rate is in what was sent.
      expect(sent.getOutput(1).amount ?? 0n).toBeLessThan(refused.getOutput(1).amount ?? 0n);
    });

    it('is copied whole, is there to copy by hand when the clipboard refuses, and goes with the next click and another wallet', async () => {
      const wallet = separateAddressLeatherWallet();
      await boot(wallet, electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture());
      net.broadcastReject = 'no answer';
      net.broadcastRejectStatus = 502;
      // Read-only storage: the mint is on no list.
      jest.spyOn(TestBed.inject(WalletHistoryService).stores.storage, 'save').mockRejectedValue(new Error('full'));
      const named = (): boolean => q('[data-testid="mint-error-txid"]') !== null;
      const fail = async (): Promise<string> => {
        mintButton().click();
        fixture.detectChanges();
        expect(named()).toBe(false);
        await settle(() => fixture.detectChanges(), named);
        return btc.Transaction.fromRaw(hex.decode(net.broadcasts[net.broadcasts.length - 1])).id;
      };
      const id = await fail();

      const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const copy = (): HTMLElement | null => q('[data-testid="mint-error-copy"]');
      copy()?.click();
      await settle(() => fixture.detectChanges(), () => textOf(copy()) === 'Copied');
      expect(q('[data-testid="mint-error-copy-failed"]')).toBeNull();
      copy()?.click();
      await settle(() => fixture.detectChanges(), () => q('[data-testid="mint-error-copy-failed"]') !== null);
      expect(textOf(q('[data-testid="mint-error-copy-failed"]'))).toBe(`Copying did not work. Select the text here and copy it yourself. ${id}`);
      expect(writeText.mock.calls).toEqual([[id], [id]]);
      Reflect.deleteProperty(navigator, 'clipboard');

      // It may be out, so the button stays off until the person starts over.
      expect(mintButton().disabled).toBe(true);
      q('[data-testid="start-over"]')?.click();
      await settle(() => fixture.detectChanges(), () => !mintButton().disabled);
      expect(named()).toBe(false);
      await fail();
      expect(q('[data-testid="mint-error-copy-failed"]')).toBeNull();
      expect(component.unlistedTxid()).not.toBeNull();
      TestBed.inject(WalletService).disconnectWallet();
      fixture.detectChanges();
      expect(named()).toBe(false);
      // The error of another wallet never names it.
      const page = component as unknown as { snap: WritableSignal<MintSnapshot> };
      page.snap.set({ ...page.snap(), state: 'error', ...describeTxFailure('Failed to fetch'), failureCode: 'broadcast-outcome-unknown' });
      expect(component.mintCat21Error()).not.toBe('');
      expect(component.unlistedTxid()).toBeNull();
    });
  });
  // mint() reads the rate at the click but the pick from the last finished
  // recompute; the button waits for the recompute of a new rate.
  describe('a fee rate change', () => {
    it('disables Mint until the recompute for the new rate has landed', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      expect(mintButton().disabled).toBe(false);

      component.onFeeRateInput('3');
      fixture.detectChanges();
      expect(mintButton().disabled).toBe(true);
      expect(q('[data-testid="funding-scanning-reason"]')).not.toBeNull();

      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      expect(component.verdictFeeRate()).toBe(3);
      expect(mintButton().disabled).toBe(false);
    });
  });

  // A coin read that fails is not a transaction that failed: the line is the
  // SDK's coins-unavailable sentence and never says something "was not sent".
  describe('a coin read that fails', () => {
    it('says the coins could not be loaded, not that a transaction was not sent', async () => {
      await boot(separateAddressWallet(), electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture(), undefined, undefined, 503);

      const line = textOf(q('[data-testid="utxo-error"]'));
      expect(line).toBe(coinsUnavailableFailure('').userMessage);
      expect(line).not.toContain('sent');
      expect(line).not.toContain('not have been sent');
      expect(q('[data-testid="mint-error"]')).toBeNull();
    });
  });

  // A click at a fractional rate reaches the wallet's signature: nothing between
  // the click and mint() touches an input, which would mark the preview stale
  // and make the SDK refuse every click (preview-stale).
  // A coin whose change would be below dust (ordpool-sdk b41e0d9): the card
  // names everything the coin does not keep as the cat's postage as the fee,
  // and that is the fee of the transaction broadcast, which has no change.
  describe('a coin whose change would be below dust', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('the card fee is the coin minus the postage, the fee broadcast, and names the leftover over the rate', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const total = component.totalMintSpendSats() ?? 0;
      expect(total).toBeGreaterThan(0);
      fixture.destroy();
      TestBed.resetTestingModule();

      const coin = electrsUtxo('f', total + 1);
      await boot(separateAddressLeatherWallet(), coin, cleanOutputFixture());
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      const postage = Number(component.activeSimulationView()?.amountToRecipient ?? 0);
      expect(postage).toBeGreaterThan(0);
      component.openCoinList();
      fixture.detectChanges();
      // "Fee N sat, including M sat of change too small to send back"
      const line = textOf(q('[data-testid="utxo-row-fee"]')).match(/^Fee ([\d\s]+) sats, including ([\d\s]+) sats of change too small to send back$/);
      if (!line) { throw new Error(`fee line: ${textOf(q('[data-testid="utxo-row-fee"]'))}`); }
      const [cardFee, cardLeftover] = [line[1], line[2]].map((n) => Number(n.replace(/\s/g, '')));
      expect(cardFee).toBe(coin.value - postage);

      // FORM-CONCEPT afbbcac: Details names the leftover as an indented part
      // of the network fee, and the main rows add up to "You pay".
      q('[data-testid="mint-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      const leftover = q('[data-testid="mint-leftover"]');
      expect(leftover?.classList.contains('mint-ledger-part')).toBe(true);
      const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.mint-ledger > .mint-ledger-row'));
      expect(textOf(rows[rows.indexOf(leftover as Element) - 1]?.firstElementChild ?? null)).toBe(LEDGER_LABELS.networkFee);
      const sats = (el: Element): number => Number(textOf(el.children[1]).replace(/ sats$/, '').replace(/\s/g, ''));
      expect(sats(leftover as Element)).toBe(cardLeftover);
      const mainSum = rows.filter((r) => !r.classList.contains('mint-ledger-part')).reduce((sum, r) => sum + sats(r), 0);
      expect(mainSum).toBe(component.totalMintSpendSats());
      expect(textOf(q('[data-testid="cost-price"]'))).toMatch(new RegExp(`^You pay ${formatSats(mainSum).replace(/\s+/g, ' ')} sats`));

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => net.broadcasts.length > 0 || component.mintCat21Error() !== '');
      expect(component.mintCat21Error()).toBe('');
      const minted = btc.Transaction.fromRaw(hex.decode(net.broadcasts[0]));
      expect(minted.outputsLength).toBe(1);
      expect(Number(BigInt(coin.value) - (minted.getOutput(0).amount ?? 0n))).toBe(cardFee);
      // The leftover is what that fee pays beyond the rate at the size built.
      expect(cardLeftover).toBe(cardFee - feeSatsAtRate(minted.vsize, component.verdictFeeRate() ?? 0));
    });
  });

  describe('a normal mint at 1.5 sat/vB', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('reaches the signature and broadcasts a mint at that rate', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('e', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, cleanOutputFixture());
      component.onFeeRateInput('1.5');
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready' && component.verdictFeeRate() === 1.5);

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => net.broadcasts.length > 0 || component.mintCat21Error() !== '');
      expect(component.mintCat21Error()).toBe('');
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(coin)]);
    });
  });

  // The fee the person reads is the fee the transaction pays: the SDK signs
  // the fee of the preview row of the chosen coin (one way of measuring).
  describe('the fee shown is the fee signed', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('the network fee in Details equals the fee of the broadcast mint', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('e', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, cleanOutputFixture());
      component.onFeeRateInput('1.5');
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready' && component.verdictFeeRate() === 1.5);

      // The Network fee row of the Details grid: label, sats, fiat, vB.
      const feeCells = Array.from(q('[data-testid="mint-fee-row"]')?.children ?? []).map((c) => textOf(c));
      expect(feeCells[0]).toBe('Network fee');
      const shownFee = Number(feeCells[1].replace(/ sats$/, '').replace(/\s/g, ''));
      expect(shownFee).toBeGreaterThan(0);
      // SEAM (load-bearing): the coin card names the same fee, from the SDK's
      // candidateFees row of the coin the mint spends.
      component.openCoinList();
      fixture.detectChanges();
      const cardFee = textOf(q('[data-testid="utxo-row-fee"]'));
      expect(cardFee).toBe(`Fee ${shownFee.toLocaleString('en-US').replace(/,/g, ' ')} sats`);

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => net.broadcasts.length > 0 || component.mintCat21Error() !== '');
      expect(component.mintCat21Error()).toBe('');
      const minted = btc.Transaction.fromRaw(hex.decode(net.broadcasts[0]));
      expect(minted.inputsLength).toBe(1);
      let outputs = 0n;
      for (let i = 0; i < minted.outputsLength; i++) { outputs += minted.getOutput(i).amount ?? 0n; }
      expect(Number(BigInt(coin.value) - outputs)).toBe(shownFee);
    });
  });

  // SEAM (load-bearing): the cost line's lead, its Details toggle, the toggle's
  // accessible name, the Paid from link and the coin list heading are the SDK's COST_LINE_LABELS, the same words cat21.space, cubes and cat21-wallet show.
  describe('cost line labels', () => {
    it('leads the cost line with COST_LINE_LABELS.pay and names the toggle COST_LINE_LABELS.details, its accessible name COST_LINE_LABELS.payDetailsAria', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      expect(textOf(q('[data-testid="cost-price"] .mint-nw'))?.startsWith(`${COST_LINE_LABELS.pay} `)).toBe(true);
      expect(textOf(q('[data-testid="mint-cost-details"] > summary'))).toBe(COST_LINE_LABELS.details);
      expect(q('[data-testid="mint-cost-details"] > summary')?.getAttribute('aria-label')).toBe(COST_LINE_LABELS.payDetailsAria);
      expect([COST_LINE_LABELS.pay, COST_LINE_LABELS.details, COST_LINE_LABELS.payDetailsAria]).toEqual(['You pay', 'Details', 'Cost details']);
    });

    it('names the Paid from link COST_LINE_LABELS.changeCoin and the coin list it opens COST_LINE_LABELS.payFromHeading', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      q('[data-testid="mint-cost-details"] summary')?.dispatchEvent(new Event('click'));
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

  // SEAM (load-bearing): the Details rows are named by the SDK's LEDGER_LABELS,
  // the same words cat21.space and cubes put on the same rows.
  describe('ledger labels', () => {
    it('names every Details row with the SDK\'s LEDGER_LABELS', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      q('[data-testid="mint-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.mint-ledger > .mint-ledger-row > span:first-child, .mint-ledger > .mint-ledger-full > span:first-child')).map((c) => textOf(c));
      expect(labels).toEqual([LEDGER_LABELS.networkFee, LEDGER_LABELS.newAsset('cat'), LEDGER_LABELS.change, LEDGER_LABELS.paidFrom]);
      expect(labels).toEqual(['Network fee', 'Your new cat', 'Change back to you', 'Paid from']);
    });
  });

  // SEAM (load-bearing): every fiat amount of the form is the SDK's
  // formatFiatAmount at the live rate in the visitor's currency, the same
  // figure cat21.space and cubes show for the same sats.
  describe('fiat amounts', () => {
    it('the cost line and the Details column show formatFiatAmount at the live rate, in the visitor\'s currency', async () => {
      conversions = { time: Math.floor(Date.now() / 1000), USD: 90_000, EUR: 80_000 };
      fiatCurrency = 'EUR';
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      const total = component.totalMintSpendSats();
      expect(total).toBeGreaterThan(0);
      const eur = (sats: number): string => (formatFiatAmount(sats, 80_000, { currency: 'EUR' }) ?? '').replace(/\s+/g, ' ');
      expect(textOf(q('[data-testid="cost-price"]'))).toBe(`You pay ${formatSats(total ?? 0).replace(/\s+/g, ' ')} sats (${eur(total ?? 0)})`);

      q('[data-testid="mint-cost-details"] summary')?.dispatchEvent(new Event('click'));
      fixture.detectChanges();
      const feeCells = Array.from(q('[data-testid="mint-fee-row"]')?.children ?? []).map((c) => textOf(c));
      const fee = Number(feeCells[1].replace(/ sats$/, '').replace(/\s/g, ''));
      expect(feeCells[2]).toBe(eur(fee));
    });

    it('without a live rate the form shows sats alone', async () => {
      await boot(separateAddressWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      expect(textOf(q('[data-testid="cost-price"]'))).toMatch(/^You pay [\d ]+ sats$/);
    });
  });

  // A refused broadcast says what to do, never the node's raw text (HQ
  // FORM-CONCEPT.md: an error is one plain line above the button).
  describe('a refused broadcast', () => {
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    it('shows the SDK\'s userMessage above the button, not the node\'s reject text', async () => {
      leather = installLeatherSigner();
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressLeatherWallet(), coin, cleanOutputFixture());
      const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
      net.broadcastReject = raw;

      mintButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintCat21Error() !== '');

      const line = textOf(q('[data-testid="mint-error"]'));
      expect(line).toBe(describeTxFailure(raw).userMessage);
      expect(line).not.toContain('{"code"');
      expect(line).not.toContain('sendrawtransaction');
      expect(q('[data-testid="mint-success"]')).toBeNull();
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
      await boot(separateAddressCat21Wallet(), electrsUtxo('f', COVERING_SCANNED), cleanOutputFixture());
      mintButton().click();
      await settle(() => fixture.detectChanges(), () => q('[data-testid="mint-error"]') !== null);
      expect(cat21.asked).toEqual(['signPsbt']);
      expect(net.broadcasts).toEqual([]);
    }

    it('is forgotten, and its sentence stays above the connect button', async () => {
      await refusedWith(16);
      expect(TestBed.inject(WalletService).connectedWallet$.getValue()).toBeNull();
      expect(q('[data-testid="mint-cat-button"]')).toBeNull();
      const connect = q('[data-testid="connect-wallet-trigger"]');
      const sentence = q('[data-testid="mint-error"]');
      expect(textOf(connect)).toBe('Connect a wallet');
      expect(textOf(sentence)).toBe('Your wallet is not connected to this site any more. Connect it and try again.');
      expect(sentence && connect && (sentence.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    });

    it('any other refusal leaves the wallet connected and the button in place', async () => {
      await refusedWith(4001);
      expect(TestBed.inject(WalletService).connectedWallet$.getValue()).toEqual(separateAddressCat21Wallet());
      expect(q('[data-testid="mint-cat-button"]')).not.toBeNull();
      expect(textOf(q('[data-testid="mint-error"]'))).not.toMatch(/not connected|words for developers/);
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
  // An index lists a spent coin as free until it has read the transaction that
  // spends it. The page knows better (ordpool-sdk own-spends.ts), and keeps
  // knowing it from one mint to the next.
  describe('a second mint right after the first', () => {
    const WAIT = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';
    let leather: ReturnType<typeof installLeatherSigner>;
    afterEach(() => leather.uninstall());

    const signedCoins = (): string[] => leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex));

    /** One mint from the click to the success panel. */
    async function send(): Promise<void> {
      mintButton().click();
      await settle(() => fixture.detectChanges(), () => component.mintCat21Success() !== undefined || component.mintCat21Error() !== '');
      expect(component.mintCat21Error()).toBe('');
    }

    /** The success panel's button, then the form again with its funding settled. */
    async function startAgain(): Promise<void> {
      const again = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) => textOf(b) === 'Mint another cat');
      if (!again) { throw new Error('no way to mint again'); }
      again.click();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && !component.utxoLoading());
    }

    it('spends the other coin, although the index still lists the first as free', async () => {
      leather = installLeatherSigner();
      const first = electrsUtxo('e', COVERING_SCANNED);
      const second = electrsUtxo('f', COVERING_SCANNED + 5_000);
      await boot(separateAddressLeatherWallet(), [[first, cleanOutputFixture()], [second, cleanOutputFixture()]], null);
      await send();
      expect(signedCoins()).toEqual([outpointOf(first)]);

      await startAgain();
      expect(component.resolvedFundingCoin()).toMatchObject({ txid: second.txid, vout: second.vout });
      await send();
      expect(signedCoins()).toEqual([outpointOf(first), outpointOf(second)]);
      expect(net.broadcasts).toHaveLength(2);
    });

    it('waits for the block when no other coin covers it: the SDK\'s sentence, no address, the button closed', async () => {
      leather = installLeatherSigner();
      await boot(separateAddressLeatherWallet(), electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      await send();
      await startAgain();
      expect(component.insufficientFunds()?.kind).toBe('waiting-for-block');
      expect(q('[data-testid="funding-insufficient-message"]')?.textContent).toBe(WAIT);
      expect(q('[data-testid="funding-insufficient-copy"]')).toBeNull();
      expect(mintButton().disabled).toBe(true);
      expect(signedCoins()).toHaveLength(1);
    });

    // The change is listed before a block holds it, and ord reads no coin that
    // is in no block. The sentence stands instead of a warning about the coin.
    it('waits as well when the only coin is the change ord cannot read yet, without a warning about it', async () => {
      leather = installLeatherSigner();
      const wallet = separateAddressLeatherWallet();
      await boot(wallet, electrsUtxo('e', COVERING_SCANNED), cleanOutputFixture());
      await send();
      const sent = btc.Transaction.fromRaw(hex.decode(net.broadcasts[0]));
      const change = { ...electrsUtxo('a', Number(sent.getOutput(sent.outputsLength - 1).amount)), txid: sent.id, vout: sent.outputsLength - 1 };
      net.utxosByAddress.set(wallet.paymentAddress, [change]);
      net.scans.set(outpointOf(change), 'ord-unavailable');

      await startAgain();
      expect(component.fundingStatus()).toBe('expert-required');
      expect(q('[data-testid="funding-insufficient-message"]')?.textContent).toBe(WAIT);
      expect(q('[data-testid="funding-warning"]')).toBeNull();
      expect(component.showCoinList()).toBe(false);
      expect(mintButton().disabled).toBe(true);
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
      const fee = q('[data-testid="cat21-fee-rate"]');
      if (!(fee instanceof HTMLInputElement)) { throw new Error('fee input not rendered'); }
      fee.value = '7';
      fee.dispatchEvent(new Event('input'));
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'insufficient' && component.verdictFeeRate() === 7);

      const required = missing().requiredSats ?? 0;
      expect(required).not.toBe(atFirstRate);
      const sentence = `There is not enough bitcoin in your wallet to pay for this mint at this fee rate. Send at least ${formatSatAmount(required)} to ${wallet.paymentAddress}, or lower the fee rate.`;
      expect(shown()).toBe(sentence);
      expect((q('[data-testid="funding-insufficient-copy"]') as unknown as { text: string }).text).toBe(wallet.paymentAddress);

      fee.value = '';
      fee.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(component.verdictFeeRate()).toBe(7);
      expect(shown()).toBe(sentence);
    });

    it('gives the amount its value in the visitor\'s currency', async () => {
      conversions = { time: Math.floor(Date.now() / 1000), USD: 50_000 };
      await boot(separateAddressWallet(), electrsUtxo('9', 600), cleanOutputFixture());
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
      await settle(() => fixture.detectChanges(), () => component.verdictFeeRate() === 9 && component.fundingCta().kind === 'warning');
      expect(listIn(places[1]) === before[1]).toBe(true);
      expect(listIn(places[1]).open).toBe(true);
    });
  });

  // What the SDK's landing check found on a coin it read, as that coin's row
  // mark (`landingRefusal`), and the recommendation label it allows
  // (`recommendedUsable`): a coin refused outright is never "Recommended" or
  // "Best fit", even while it stays the recommendation for want of another.
  describe('row marks and the recommendation label, from the landing check', () => {
    const HARD = 'The coin paying for this mint carries a cat whose number is not known, and it has no position on the coin, so it is not used.';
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
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && q('[data-testid="utxo-landing-mark"]') !== null);
      const row = rowOf(cat.txid);
      expect(badges(row)).toEqual([]);
      const mark = row.querySelector('[data-testid="utxo-landing-mark"]');
      expect(textOf(mark)).toBe(HARD);
      expect(mark?.getAttribute('data-kind')).toBe('hard');
      expect(mintButton().disabled).toBe(true);
    });

    // Every sentence that counts has its list beside it, wherever the page
    // prints it. The snapshot is the orchestrator's own, with counted sentences
    // in the places it carries them.
    it('a counted sentence has its own list on the coin row, in the blocked reason and in both errors', async () => {
      const cat = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), cat, catOutputFixture());
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && q('[data-testid="utxo-landing-mark"]') !== null);
      const counted = (digit: string, n: number) => ({
        userMessage: `This coin carries ${n} inscriptions.`,
        userMessageCounts: [{
          label: `${n} inscriptions`, kind: 'inscription' as const, complete: true,
          items: Array.from({ length: n }, (_, i) => { const id = `${digit.repeat(64)}i${i}`; return { kind: 'inscription' as const, id, name: `Inscription ${id}`, link: { kind: 'inscription' as const, ref: id } }; }),
        }],
      });
      const page = component as unknown as { snap: WritableSignal<MintSnapshot>; mintAttempted: boolean };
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
      expect(listIn(q('[data-testid="mint-blocked-reason"]'))).toEqual(expected('2', 12));

      patch({ state: 'error', ...counted('3', 13) });
      expect(listIn(q('[data-testid="utxo-error"]')?.parentElement)).toEqual(expected('3', 13));
      // A click: the state goes through `minting` before the error.
      page.mintAttempted = true;
      patch({ state: 'minting' });
      patch({ state: 'error', ...counted('4', 14) });
      expect(listIn(q('[data-testid="mint-error"]')?.parentElement)).toEqual(expected('4', 14));
    });

    it('a refused coin passed over for another: the refused row carries the SDK sentence, the coin that pays keeps its label and no mark', async () => {
      const cat = electrsUtxo('d', COVERING_SCANNED);
      const inscribed = electrsUtxo('a', COVERING_SCANNED + 5_000);
      await boot(separateAddressWallet(), [[cat, catOutputFixture()], [inscribed, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && component.resolvedFundingCoin()?.txid === inscribed.txid);
      const refused = rowOf(cat.txid);
      expect(badges(refused)).toEqual([]);
      expect(textOf(refused.querySelector('[data-testid="utxo-landing-mark"]'))).toBe(HARD);
      const paying = rowOf(inscribed.txid);
      expect(badges(paying)).toEqual(['Best fit']);
      expect(paying.querySelector('[data-testid="utxo-landing-mark"]')).toBeNull();
      expect(mintButton().disabled).toBe(false);
    });

    // electrs still lists a coin in the UTXO read while its outspend answer says
    // a mempool transaction spends it: the SDK never uses it (`outpoint-spent`).
    it('a coin already spent: passed over for another with the SDK sentence on its row, and refused when picked by hand', async () => {
      const SPENT = 'This coin has already been spent, so it is not used.';
      const spent = electrsUtxo('d', COVERING_SCANNED);
      const unspent = electrsUtxo('a', COVERING_SCANNED + 5_000);
      await boot(separateAddressWallet(), [[spent, { ...leavingInscriptionFixture(`${'e'.repeat(64)}i0`), spentInMempool: true }], [unspent, leavingInscriptionFixture(INSCRIPTION_ID)]], null);
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && component.resolvedFundingCoin()?.txid === unspent.txid);
      const mark = rowOf(spent.txid).querySelector('[data-testid="utxo-landing-mark"]');
      expect(textOf(mark)).toBe(SPENT);
      expect(mark?.getAttribute('data-kind')).toBe('hard');
      expect(badges(rowOf(spent.txid))).toEqual([]);
      expect(badges(rowOf(unspent.txid))).toEqual(['Best fit']);
      expect(mintButton().disabled).toBe(false);

      (rowOf(spent.txid).querySelector('[data-testid="utxo-row-pick"]') as HTMLInputElement).click();
      await settle(() => fixture.detectChanges(), () => q('[data-testid="mint-blocked-reason"]') !== null);
      expect(textOf(q('[data-testid="mint-blocked-reason"]'))).toBe(`${SPENT} Choose another coin`);
      expect(q('[data-testid*="-consent-check-"]')).toBeNull();
      expect(mintButton().disabled).toBe(true);
    });
  });
});
