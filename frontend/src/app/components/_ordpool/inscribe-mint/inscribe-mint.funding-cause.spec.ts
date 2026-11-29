/**
 * @test-kind unit
 * Real:   InscribeMintComponent with its production template; ordpool-sdk loaded for real and wired the way app.module.ts wires it (InscribeMintOrchestrator, UtxoContentScanner, Cat21Service, Cat21ApiService, WalletService, recommendFunding, expertRequiredCause)
 * Faked:  fetch: electrs /api/address/:a/utxo (electrsConfirmedUtxoFixture, ordpool-sdk/testing, captured), ord and cat21-ord /output (the SDK's inscribedOutputFixture / cleanOutputFixture, or HTTP 503 for a failed scan); WalletService storage (a persisted LAST_CONNECTED_WALLET); Leather's window.LeatherProvider signPsbt (the { result: { hex } } shape the SDK's Leather signer reads, signing with the harness key); StateService.recommendedFees$ (the websocket feed) -> recommendedFeesFixture (ordpool-sdk); the `fundingContentScan` port, in the unnamed-assets cases only, answering the bare 'has-assets' a ContentScanPort may return (ports.ts UtxoClassification) and the real scanner never does; mempool's SeoService and relativeUrl pipe (upstream, not read by the funding panel)
 * Proves: the expert-required warning says which of the SDK's three causes blocks the inscription while the CTA stays disabled; the recommended badge appears only for a recommendation the inscription may spend; on asset-notice, Inscribe has the wallet sign a commit funded by the recommended asset coin the notice names
 */
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import * as fs from 'fs';
import * as path from 'path';
import { of } from 'rxjs';

import { catOutputFixture, cleanOutputFixture, ContentScanPort, InscribePreview, inscribedOutputFixture, rareSatOutputFixture, recommendedFeesFixture, singleAddressCaveat, TxnOutput, WalletInfo, shortenIdentifier, formatSats } from 'ordpool-sdk';
import { cat21CatUrl, cat21SatUrl } from '../funding-asset-list/funding-asset-list.component';

import { fundingContentScan } from '@app/services/ordinals/sdk-tokens';
import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import {
  CoinScan, electrsUtxo, FakeNetwork, inputOutpoint, installLeatherSigner, oneAddressWallet, outpointOf, sdkProviders,
  separateAddressLeatherWallet, separateAddressWallet, settle, textOf,
  shortId,
} from '../funding-panel.spec-harness';
import { InscribeMintComponent } from './inscribe-mint.component';
import { FundingAssetListComponent } from '../funding-asset-list/funding-asset-list.component';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';

/** mempool's router-prefix pipe; identity here, the funding panel only reads the link target. */
@Pipe({ name: 'relativeUrl' })
class RelativeUrlStubPipe implements PipeTransform {
  transform(url: string): string { return url; }
}

const INSCRIPTION_ID = 'c'.repeat(64) + 'i0';

/** The three warning texts, as a reader sees them. */
const LEAVE_SENTENCE = 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';
const CHOOSE_LINE = 'Choose a coin above, or send plain bitcoin to your payment address.';
const NAMED_ASSETS_TEXT =
  'Every coin that covers this payment carries assets ' +
  `Inscription: ${shortId(INSCRIPTION_ID)} ` +
  `${LEAVE_SENTENCE} ${CHOOSE_LINE}`;
const UNNAMED_ASSETS_TEXT =
  'A coin that covers this payment carries something the scan could not identify. ' +
  `${LEAVE_SENTENCE} ${CHOOSE_LINE}`;
const UNKNOWN_CONTENT_TEXT =
  'We could not check what your coins carry, because the scan got no answer. Try again ' +
  CHOOSE_LINE;
/**
 * The custody line a one-address wallet's warning box carries, as read: the
 * SDK caveat's first sentence, "Why?", then the rest (closed, still in the DOM).
 */
const ONE_ADDRESS_CAVEAT = (() => {
  const full = singleAddressCaveat('cats', 'UniSat');
  const end = full.indexOf('. ');
  return `${full.slice(0, end + 1)} Why? ${full.slice(end + 2)}`;
})();
/** A one-address wallet's warning text: the custody line sits before the closing action line. */
const onOneAddress = (text: string): string => text.replace(CHOOSE_LINE, `${ONE_ADDRESS_CAVEAT} ${CHOOSE_LINE}`);

/** Covers the inscription at the fixture's fee rate, and is at or below the auto-scan ceiling, so the row is scanned too. */
const COVERING_SCANNED = 20_000;
/** Covers the inscription and is above the auto-scan ceiling, so only the funding port classifies it. */
const COVERING_UNSCANNED = 60_000;

describe('InscribeMintComponent funding causes (real ordpool-sdk)', () => {
  let net: FakeNetwork;
  let fixture: ComponentFixture<InscribeMintComponent>;
  let component: InscribeMintComponent;
  const realFetch = globalThis.fetch;

  afterEach(() => {
    fixture?.destroy();
    globalThis.fetch = realFetch;
  });

  /**
   * Boot the page for `wallet` holding one `coin` whose two `/output` reads
   * answer `scan`, registered before the page reads anything, and settle the
   * funding panel past scanning once a file is chosen. `scanPort` replaces the orchestrator's
   * funding port for the unnamed-assets cases.
   */
  async function boot(wallet: WalletInfo, coin: TxnOutput, scan: CoinScan | null, scanPort?: ContentScanPort, catNumbers?: ReadonlyMap<string, number>): Promise<void> {
    net = new FakeNetwork();
    net.utxosByAddress.set(wallet.paymentAddress, [coin]);
    if (scan) { net.scans.set(outpointOf(coin), scan); }
    catNumbers?.forEach((number, id) => net.catNumbers.set(id, number));
    net.install();
    TestBed.configureTestingModule({
      declarations: [InscribeMintComponent, FundingAssetListComponent, ShortenStringPipe],
      imports: [CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        ...sdkProviders(wallet),
        ...(scanPort ? [{ provide: fundingContentScan, useValue: scanPort }] : []),
        { provide: StateService, useValue: { recommendedFees$: of(recommendedFeesFixture()), conversions$: of(null), fiatCurrency$: of('USD') } },
        { provide: SeoService, useValue: { setTitle: () => undefined, setDescription: () => undefined } },
      ],
    }).overrideComponent(InscribeMintComponent, {
      set: { template: fs.readFileSync(path.join(__dirname, 'inscribe-mint.component.html'), 'utf8') },
    });
    fixture = TestBed.createComponent(InscribeMintComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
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
    const n = (v: number): string => formatSats(v);
    const line = (): string => textOf(q('[data-testid="inscribe-total-cost"]'));
    const shownFor = (p: InscribePreview): string => `You pay ${n(p.totalSpentSats)} sat ${n(p.commitVsize + p.revealVsize)} vB`;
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
      expect(cells[1]).toBe(`${n(metadata.feeSats)} sat`);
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
      const before = component.costView(true)?.totalSats;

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
      expect(component.costView(true)?.totalSats).toBeGreaterThan(before ?? Infinity);
    });
  });

  describe('named-assets: a one-address wallet whose only covering coin carries a named inscription', () => {
    beforeEach(async () => {
      await boot(oneAddressWallet(), electrsUtxo('a', COVERING_SCANNED), inscribedOutputFixture(INSCRIPTION_ID));
    });

    it('renders the named-assets warning, naming the inscription, with the CTA disabled', () => {
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('named-assets');
      expect(textOf(warning)).toBe(onOneAddress(NAMED_ASSETS_TEXT));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning names what the coin carries', () => {
      expect(textOf(q('[data-testid="funding-warning-assets"]'))).toBe(`Inscription: ${shortId(INSCRIPTION_ID)}`);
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
      const oneAddress = q('[data-testid="funding-notice-one-address"]');
      const first = textOf(oneAddress?.querySelector('[data-testid="caveat-first"]') ?? null);
      const rest = textOf(oneAddress?.querySelector('details [data-testid="caveat-rest"]') ?? null);
      expect(first).toBe('Your UniSat wallet keeps your coins and your cats at one address.');
      expect(`${first} ${rest}`).toBe(singleAddressCaveat('cats', 'UniSat'));
      expect(textOf(notice)).not.toContain('separate payment address');
      expect(q('[data-testid="funding-notice-separate-address"]')).toBeNull();
      expect(textOf(notice?.querySelector('[data-testid="funding-asset-inscriptions"]') ?? null)).toBe(`Inscription: ${shortId(INSCRIPTION_ID)}`);
    });

    it('does not mark the blocked coin as recommended', () => {
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
      expect(textOf(q('[data-testid="utxo-row"][data-bucket="assets"] [data-testid="utxo-row-assets"]'))).toBe(`Inscription ${shortenIdentifier(INSCRIPTION_ID)}`);
    });
  });

  describe('unnamed-assets: the port says has-assets and names nothing', () => {
    it('renders the unnamed-assets warning with the CTA disabled, on a separate-address wallet', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('unnamed-assets');
      expect(textOf(warning)).toBe(UNNAMED_ASSETS_TEXT);
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan could not identify what the coin carries', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(oneAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('carries something the scan could not identify');
    });

    it('does not mark the blocked coin as recommended', async () => {
      const coin = electrsUtxo('b', COVERING_UNSCANNED);
      await boot(separateAddressWallet(), coin, null, bareHasAssetsPort(outpointOf(coin)));
      expect(q('[data-testid="utxo-recommended"]')).toBeNull();
    });
  });

  describe('unknown-content: the only covering coin\'s scan fails', () => {
    it('blocks a SEPARATE-address wallet too: unknown-content warning, CTA disabled', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      const warning = q('[data-testid="funding-warning"]');
      expect(warning?.getAttribute('data-cause')).toBe('unknown-content');
      expect(textOf(warning)).toBe(UNKNOWN_CONTENT_TEXT);
      expect(inscribeButton().disabled).toBe(true);
    });

    it('renders the same warning on a one-address wallet', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(oneAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toBe(onOneAddress(UNKNOWN_CONTENT_TEXT));
      expect(inscribeButton().disabled).toBe(true);
    });

    it('justifies the block: the warning says the scan got no answer and offers the retry', async () => {
      const coin = electrsUtxo('d', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, 'ord-unavailable');
      expect(textOf(q('[data-testid="funding-warning"]'))).toContain('because the scan got no answer');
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

    it('asset-notice: a named-asset coin on a separate-address wallet is marked recommended, CTA enabled', async () => {
      const coin = electrsUtxo('f', COVERING_SCANNED);
      await boot(separateAddressWallet(), coin, inscribedOutputFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="utxo-recommended"]'))).toBe('Recommended');
      expect(inscribeButton().disabled).toBe(false);
    });

    // The separate-address branch of the notice (audit F3).
    it('asset-notice on a separate-address wallet keeps the reassurance and names the coin\'s assets', async () => {
      await boot(separateAddressWallet(), electrsUtxo('f', COVERING_SCANNED), inscribedOutputFixture(INSCRIPTION_ID));
      expect(textOf(q('[data-testid="funding-notice-separate-address"]'))).toBe(
        'Your wallet pays from a separate payment address.',
      );
      expect(q('[data-testid="funding-notice-one-address"]')).toBeNull();
      expect(textOf(q('[data-testid="funding-asset-notice"] [data-testid="funding-asset-inscriptions"]'))).toBe(`Inscription: ${shortId(INSCRIPTION_ID)}`);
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
      await boot(separateAddressLeatherWallet(), coin, inscribedOutputFixture(INSCRIPTION_ID));
      expect(component.fundingCta().kind).toBe('notice');
      expect(textOf(q('[data-testid="funding-asset-notice"]'))).toContain(`Inscription: ${shortId(INSCRIPTION_ID)}`);

      await settle(() => fixture.detectChanges(), () => !component.repricing());

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));

      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(coin)]);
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
    it('a cat coin whose number is unknown keeps the count and links the cat21.space page of the sat its cats sit on', async () => {
      const scan = catOutputFixture();
      await boot(oneAddressWallet(), electrsUtxo('d', COVERING_SCANNED), scan);
      const link = q('[data-testid="utxo-cat-sat-link"]');
      expect(link?.getAttribute('href')).toBe(cat21SatUrl(scan.cat21Ord.sat_ranges[0][0]));
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener');
    });

    // The picker row and the warning's list decide the cat fallback the same
    // way for every input: the sat is compared with null, so sat 0 links too.
    it('a cat on sat 0 is linked to its sat page in the picker row and in the warning alike', async () => {
      const cat = catOutputFixture();
      const onSatZero: ReadonlyArray<readonly [number, number]> = [[0, 546]];
      const scan = { ...cat, cat21Ord: { ...cat.cat21Ord, sat_ranges: onSatZero } };
      await boot(oneAddressWallet(), electrsUtxo('d', COVERING_SCANNED), scan);
      expect(q('[data-testid="utxo-cat-sat-link"]')?.getAttribute('href')).toBe(cat21SatUrl(0));
      expect(q('[data-testid="funding-warning-assets"] [data-testid="funding-asset-cat-sat-link"]')?.getAttribute('href')).toBe(cat21SatUrl(0));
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
      expect(textOf(q('[data-testid="funding-warning-assets"] [data-testid="funding-asset-cats"]'))).toBe('CAT-21 cat: Cat #0');
    });

    it('a rare-sat coin links the sat by its number', async () => {
      const scan = rareSatOutputFixture();
      await boot(oneAddressWallet(), electrsUtxo('e', COVERING_SCANNED), scan);
      const sat = scan.ord.sat_ranges[0][0];
      const link = q('[data-testid="utxo-rare-sat-link"]');
      expect(link?.getAttribute('href')).toBe(cat21SatUrl(sat));
      expect(textOf(link)).toMatch(/^Rare sat · \w+ · block \d+$/);
      expect(link?.getAttribute('title')).toContain(`sat ${sat}`);
      expect(link?.getAttribute('rel')).toBe('noopener');
    });
  });
  // The insufficient line names the fee rate its verdict was computed at (audit
  // N8). An empty fee field never reaches the orchestrator, so the verdict stays
  // the one at the last valid rate; the line must name that rate and never print
  // a made-up "1 sat/vB" in its place.
  describe('insufficient names the fee rate its verdict was computed at', () => {
    it('after the fee field is cleared it still names the last valid rate', async () => {
      await boot(separateAddressWallet(), electrsUtxo('9', 600), cleanOutputFixture());
      const fee = q('[data-testid="inscribe-fee-rate"]');
      if (!(fee instanceof HTMLInputElement)) { throw new Error('fee input not rendered'); }
      fee.value = '7';
      fee.dispatchEvent(new Event('input'));
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'insufficient' && component.verdictFeeRate() === 7);
      expect(textOf(q('[data-testid="funding-insufficient-rate"]'))).toBe('7 sat/vB');

      fee.value = '';
      fee.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(component.verdictFeeRate()).toBe(7);
      expect(textOf(q('[data-testid="funding-insufficient-rate"]'))).toBe('7 sat/vB');
    });
  });
});
