/**
 * @test-kind unit
 * Real:   InscribeMintComponent with its production template; ordpool-sdk loaded for real and wired the way app.module.ts wires it (InscribeMintOrchestrator, describeFundingPick, UtxoContentScanner, Cat21Service, Cat21ApiService, WalletService)
 * Faked:  fetch: electrs /api/address/:a/utxo (electrsConfirmedUtxoFixture, ordpool-sdk/testing, captured), ord and cat21-ord /output (the SDK's cleanOutputFixture); WalletService storage (a persisted LAST_CONNECTED_WALLET); Leather's window.LeatherProvider signPsbt (the { result: { hex } } shape the SDK's Leather signer reads, signing with the harness key); StateService.recommendedFees$ (the websocket feed) -> recommendedFeesFixture (ordpool-sdk); mempool's SeoService and relativeUrl pipe (upstream, not read by the funding panel)
 * Proves: the picked coin's radio is checked only while the SDK still spends the pick; a pick the SDK drops (gone, or below the requirement at a raised fee rate) is named in a notice beside the coin the inscription spends instead; the first Inscribe click on a dropped pick is refused with nothing signed and the refusal shown, the pick is released, and the next click has the wallet sign a commit funded by the coin the panel names
 */
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import * as fs from 'fs';
import * as path from 'path';
import { BehaviorSubject, of } from 'rxjs';

import { AUTO_SCAN_MAX_VALUE_SAT, outpointKey, shortenIdentifier, shortenOutpoint, TxnOutput, UtxoContentScanner, WalletInfo } from 'ordpool-sdk';

import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import {
  electrsUtxo, FakeNetwork, inputOutpoint, installLeatherSigner, cardOutpoint, leavingInscriptionFixture, namedOutpoint, outpointOf, sdkProviders,
  oneAddressWallet, separateAddressLeatherWallet, settle, shortOutpointOf, textOf,
} from '../funding-panel.spec-harness';
import { InscribeMintComponent } from './inscribe-mint.component';
import { cleanOutputFixture, inscribedOutputFixture, recommendedFeesFixture } from 'ordpool-sdk/testing';
import { ORDPOOL_FORMAT_PIPES } from '../formats.pipe';

/** mempool's router-prefix pipe; identity here, the funding panel only reads the link target. */
@Pipe({ name: 'relativeUrl' })
class RelativeUrlStubPipe implements PipeTransform {
  transform(url: string): string { return url; }
}

/** Covers the inscription at the fixture's fee rate, not at {@link RAISED_RATE}; the best fit, so it is also the recommendation. */
const SMALL = 3_000;
/** Covers the inscription at both rates. */
const LARGE = 40_000;
/** A fee rate at which {@link SMALL} no longer covers the inscription and {@link LARGE} still does; both asserted, never assumed. */
const RAISED_RATE = '100';

// These specs run the real ordpool-sdk through many event-loop turns per
// test; on a loaded machine one hook can need more than Jest's default 5 s,
// and a hook that times out keeps running into the next test.
jest.setTimeout(30_000);

describe('InscribeMintComponent dropped selection (real ordpool-sdk)', () => {
  let net: FakeNetwork;
  let fixture: ComponentFixture<InscribeMintComponent>;
  let component: InscribeMintComponent;
  let wallet: WalletInfo;
  let leather: ReturnType<typeof installLeatherSigner>;
  let small: TxnOutput;
  let large: TxnOutput;
  beforeEach(() => { small = electrsUtxo('a', SMALL); large = electrsUtxo('b', LARGE); });
  const realFetch = globalThis.fetch;

  afterEach(() => {
    fixture?.destroy();
    leather?.uninstall();
    globalThis.fetch = realFetch;
  });

  /** The live rate, none until a test sends one. */
  let conversions$: BehaviorSubject<Record<string, number> | null>;
  beforeEach(() => { conversions$ = new BehaviorSubject<Record<string, number> | null>(null); });

  /** Boot the page for a separate-address Leather wallet holding `coins`, all clean, and settle past scanning. */
  async function boot(coins: TxnOutput[], connected: WalletInfo = separateAddressLeatherWallet()): Promise<void> {
    wallet = connected;
    leather = installLeatherSigner();
    net = new FakeNetwork();
    net.utxosByAddress.set(wallet.paymentAddress, coins);
    for (const c of coins) { net.scans.set(outpointOf(c), cleanOutputFixture()); }
    net.install();
    TestBed.configureTestingModule({
      declarations: [InscribeMintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent],
      imports: [...ORDPOOL_FORMAT_PIPES, CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        ...sdkProviders(wallet),
        { provide: StateService, useValue: { recommendedFees$: of(recommendedFeesFixture()), conversions$, fiatCurrency$: of('USD') } },
        { provide: SeoService, useValue: { setTitle: () => undefined, setDescription: () => undefined } },
      ],
    }).overrideComponent(InscribeMintComponent, {
      set: { template: fs.readFileSync(path.join(__dirname, 'inscribe-mint.component.html'), 'utf8') },
    });
    fixture = TestBed.createComponent(InscribeMintComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    pickFile();
    await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready' && !component.utxoLoading());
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
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
  }

  const q = (sel: string): HTMLElement | null => (fixture.nativeElement as HTMLElement).querySelector(sel);
  /** The outpoint of the coin the SDK will spend, or null when there is none. */
  const resolvedOutpoint = (): string | null => {
    const c = component.resolvedFundingCoin();
    return c ? outpointOf(c) : null;
  };
  const all = (sel: string): HTMLElement[] => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(sel));
  const inscribeButton = (): HTMLButtonElement => {
    const b = q('[data-testid="inscribe-btn"]');
    if (!(b instanceof HTMLButtonElement)) { throw new Error('inscribe button not rendered'); }
    return b;
  };

  /** The outpoint a coin card names (shortened in its meta line, the full value in its title). */
  const rowOutpoint = (el: HTMLElement): string | null => {
    const named = el.querySelector('[data-testid="utxo-row-outpoint"]');
    return named ? cardOutpoint(named) : null;
  };

  /** The coin cards, with the coin list opened the way a person opens it ("Change"). */
  const rows = (): HTMLElement[] => {
    if (!component.coinListOpen()) { component.openCoinList(); fixture.detectChanges(); }
    return all('[data-testid="utxo-row"]');
  };

  /** The picker row of `coin`, found by the outpoint it names. */
  function row(coin: TxnOutput): HTMLElement {
    const found = rows().find((el) => rowOutpoint(el) === outpointOf(coin));
    if (!found) { throw new Error(`no picker row for ${outpointOf(coin)}`); }
    return found;
  }

  /** Pick `coin`'s card (its radio) and let the SDK's recompute settle. */
  async function pick(coin: TxnOutput): Promise<void> {
    const radio = row(coin).querySelector('[data-testid="utxo-row-pick"]');
    if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error(`no pickable radio on ${outpointOf(coin)}`); }
    radio.click();
    await settle(() => fixture.detectChanges(), () => resolvedOutpoint() === outpointOf(coin));
  }

  /**
   * Pick a coin whose scan failed. The sat the new output lands on is
   * unchecked, so the SDK asks first: nothing resolves and the button stays
   * off until the one checkbox is ticked, then the coin is spent.
   */
  async function pickUncheckedAndConfirm(coin: TxnOutput): Promise<void> {
    const radio = row(coin).querySelector('[data-testid="utxo-row-pick"]');
    if (!(radio instanceof HTMLInputElement) || radio.disabled) { throw new Error(`no pickable radio on ${outpointOf(coin)}`); }
    radio.click();
    await settle(() => fixture.detectChanges(), () => component.consentRequests().length === 1);
    expect(component.consentRequests()[0].outpoint).toBe(outpointOf(coin));
    expect(resolvedOutpoint()).toBeNull();
    expect(inscribeButton().disabled).toBe(true);
    const box = q('[data-testid="inscribe-consent-check-0"]');
    if (!(box instanceof HTMLInputElement)) { throw new Error('no consent checkbox'); }
    box.click();
    await settle(() => fixture.detectChanges(), () => resolvedOutpoint() === outpointOf(coin));
  }

  /** Type `rate` into the fee input, as a person does. */
  function typeFeeRate(rate: string): void {
    const input = q('[data-testid="inscribe-fee-rate"]');
    if (!(input instanceof HTMLInputElement)) { throw new Error('fee input not rendered'); }
    input.value = rate;
    input.dispatchEvent(new Event('input'));
  }

  /** The cards whose radio is checked, by outpoint: the coin the SDK will spend (its `resolvedFundingUtxo`). */
  const pickedRows = (): string[] =>
    rows().filter((el) => el.querySelector<HTMLInputElement>('[data-testid="utxo-row-pick"]')?.checked).map((el) => rowOutpoint(el) ?? '?');

  describe('the total line prices the coin the inscription spends', () => {
    it('shows before any pick, for the recommendation the SDK will spend', async () => {
      await boot([small, large]);
      const spends = component.resolvedFundingCoin();
      expect(`${spends?.txid}:${spends?.vout}`).toBe(outpointOf(small));
      expect(textOf(q('[data-testid="inscribe-total-cost"]'))).toMatch(/^You pay [\d ]+ sats [\d ]+ vB$/);
    });
  });

  describe('a pick the SDK still spends', () => {
    beforeEach(async () => {
      await boot([small, large]);
      await pick(large);
    });

    it('checks the picked coin\'s radio, and only that one', () => {
      expect(pickedRows()).toEqual([outpointOf(large)]);
    });

    it('shows no dropped-selection notice', () => {
      expect(q('[data-testid="funding-dropped-selection"]')).toBeNull();
    });
  });

  // The coin the inscription spends instead may carry assets. While the drop is
  // shown the button stays enabled, so the notice naming those assets is
  // shown too, before any click: never an enabled button beside a notice
  // the page holds back.
  describe('gone, and the coin spent instead carries an inscription', () => {
    const REPLACEMENT_INSCRIPTION = 'd'.repeat(64) + 'i0';

    beforeEach(async () => {
      await boot([small, large]);
      await pick(small);
      net.utxosByAddress.set(wallet.paymentAddress, [large]);
      net.scans.set(outpointOf(large), leavingInscriptionFixture(REPLACEMENT_INSCRIPTION));
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null && component.fundingCta().kind === 'notice');
    });

    it('names the replacement coin\'s inscription beside the drop, with the button enabled', () => {
      expect(q('[data-testid="funding-dropped-selection"]')?.getAttribute('data-reason')).toBe('gone');
      expect(inscribeButton().disabled).toBe(false);
      const notice = q('[data-testid="funding-asset-notice"]');
      expect(textOf(notice?.querySelector('[data-testid="funding-notice-heading"]') ?? null)).toBe('This payment uses a coin that carries assets');
      expect(textOf(notice?.querySelector('[data-testid="funding-notice-assets"]') ?? null)).toBe(`Inscription ${shortenIdentifier(REPLACEMENT_INSCRIPTION)}`);
      expect(notice?.querySelector('[data-testid="funding-notice-assets"] a')?.getAttribute('title')).toBe(REPLACEMENT_INSCRIPTION);
    });

    it('Inscribe refuses the first click unsigned, and the next click signs only the coin the notice named before it', async () => {
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null && component.droppedSelection() === null);
      expect(leather.requests).toEqual([]);
      expect(resolvedOutpoint()).toBe(outpointOf(large));
      expect(q('[data-testid="funding-asset-notice"] [data-testid="funding-notice-assets"] a')?.getAttribute('title')).toBe(REPLACEMENT_INSCRIPTION);

      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(large)]);
    });
  });

  // On a wallet with one address, the coin spent instead of a dropped pick is
  // only what recommendFunding allows there: a coin whose inscription sits off
  // the landing sat is expert-required, so the button is disabled until the
  // person picks again, and the warning naming what that coin carries stands
  // before the button.
  describe('gone on a one-address wallet, and the only coin left carries an inscription off the landing sat', () => {
    const ONLY_COIN_INSCRIPTION = 'd'.repeat(64) + 'i0';

    beforeEach(async () => {
      await boot([small, large], oneAddressWallet());
      await pick(small);
      net.utxosByAddress.set(wallet.paymentAddress, [large]);
      net.scans.set(outpointOf(large), leavingInscriptionFixture(ONLY_COIN_INSCRIPTION));
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null && component.fundingCta().kind === 'warning');
    });

    it('the inscription spends no coin and the button is disabled', () => {
      expect(q('[data-testid="funding-dropped-selection"]')?.getAttribute('data-reason')).toBe('gone');
      expect(component.resolvedFundingCoin()).toBeNull();
      expect(inscribeButton().disabled).toBe(true);
      expect(q('[data-testid="funding-asset-notice"]')).toBeNull();
    });

    it('the warning names the inscription before the disabled button, and the drop line points to it', () => {
      const warning = q('[data-testid="funding-warning"]');
      if (!warning) { throw new Error('no warning beside the dropped pick'); }
      expect(warning.getAttribute('data-cause')).toBe('named-assets');
      expect(textOf(warning.querySelector('[data-testid="funding-warning-assets"]'))).toBe(`Inscription ${shortenIdentifier(ONLY_COIN_INSCRIPTION)}`);
      expect(warning.querySelector('[data-testid="funding-warning-assets"] a')?.getAttribute('title')).toBe(ONLY_COIN_INSCRIPTION);
      expect(warning.compareDocumentPosition(inscribeButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(textOf(q('[data-testid="funding-dropped-selection"]'))).toBe(
        `The coin you picked, ${shortOutpointOf(small)}, is no longer available. No plain coin covers the inscription right now. The warning above says why. Choose another coin`,
      );
    });
  });

  // With the inscription on the landing sat, in output 0 at the wallet's own
  // address, nothing leaves: the coin pays, and the information line says so.
  describe('gone on a one-address wallet, and the only coin left carries an inscription on the landing sat', () => {
    const ONLY_COIN_INSCRIPTION = 'd'.repeat(64) + 'i0';

    beforeEach(async () => {
      await boot([small, large], oneAddressWallet());
      await pick(small);
      net.utxosByAddress.set(wallet.paymentAddress, [large]);
      net.scans.set(outpointOf(large), inscribedOutputFixture(ONLY_COIN_INSCRIPTION));
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null && component.resolvedFundingCoin() !== null);
    });

    it('the coin pays, the information line says the inscription stays, no warning and no checkbox', () => {
      expect(q('[data-testid="funding-dropped-selection"]')?.getAttribute('data-reason')).toBe('gone');
      expect(resolvedOutpoint()).toBe(outpointOf(large));
      expect(all('[data-testid="inscribe-landing-info-line"]').map((e) => textOf(e))).toEqual([
        `The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(ONLY_COIN_INSCRIPTION)}. Both stay yours.`,
      ]);
      expect(q('[data-testid="funding-warning"]')).toBeNull();
      expect(q('[data-testid^="inscribe-consent-check-"]')).toBeNull();
      expect(inscribeButton().disabled).toBe(false);
    });
  });

  describe('gone: the picked coin left the wallet', () => {
    beforeEach(async () => {
      await boot([small, large]);
      await pick(small);
      net.utxosByAddress.set(wallet.paymentAddress, [large]);
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null);
    });

    it('names the dropped coin, says it is no longer available, and names the coin the inscription spends instead', () => {
      const notice = q('[data-testid="funding-dropped-selection"]');
      expect(notice?.getAttribute('data-reason')).toBe('gone');
      expect(textOf(notice)).toBe(
        `The coin you picked, ${shortOutpointOf(small)}, is no longer available. ` +
        `The inscription now spends ${shortOutpointOf(large)}, 40 000 sats. Choose another coin`,
      );
    });

    it('shows the spent coin with its fiat half once there is a rate', () => {
      conversions$.next({ time: Math.floor(Date.now() / 1000), USD: 50_000 });
      fixture.detectChanges();
      expect(textOf(q('[data-testid="funding-dropped-selection"]'))).toContain(`The inscription now spends ${shortOutpointOf(large)}, 40 000 sats ($20.00).`);
    });

    it('justifies the notice with the SDK\'s own record of the drop', () => {
      expect(component.droppedSelection()).toEqual({ txid: small.txid, vout: small.vout, reason: 'gone' });
      expect(namedOutpoint(q('[data-testid=\"funding-dropped-outpoint\"]'))).toBe(outpointOf(small));
      expect(namedOutpoint(q('[data-testid=\"funding-resolved-outpoint\"]'))).toBe(outpointOf(large));
    });

    it('checks only the coin the SDK spends instead, never the dropped pick', () => {
      const dropped = component.droppedSelection();
      expect(dropped).not.toBeNull();
      expect(pickedRows()).toEqual([resolvedOutpoint()]);
      expect(pickedRows()).not.toContain(dropped ? outpointOf(dropped) : '');
    });

    it('a new pick clears the notice and marks the new coin', async () => {
      await pick(large);
      expect(q('[data-testid="funding-dropped-selection"]')).toBeNull();
      expect(pickedRows()).toEqual([outpointOf(large)]);
    });

    // The harness serves no package endpoint, so a signing flow ends at the
    // transport's first request; the pin is the coin the wallet signs away.
    it('Inscribe refuses the first click unsigned, releases the pick, and the next click signs the coin the panel names', async () => {
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null && component.droppedSelection() === null);

      expect(leather.requests).toEqual([]);
      expect(textOf(q('[data-testid="inscribe-funding-reconfirm"]'))).toContain(`The selected funding UTXO ${shortenOutpoint(outpointKey(small))} is no longer available.`);
      expect(namedOutpoint(q('[data-testid="inscribe-funding-reconfirm"] [data-testid="funding-reconfirm-outpoint"]'))).toBe(outpointOf(small));
      expect(q('[data-testid="funding-dropped-selection"]')).toBeNull();
      expect(resolvedOutpoint()).toBe(outpointOf(large));

      await settle(() => fixture.detectChanges(), () => !component.repricing());

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(large)]);
      expect(q('[data-testid="inscribe-funding-reconfirm"]')).toBeNull();
    });
  });

  // The recommendation is ord's best fit, the SMALLEST covering coin, so a
  // largest-first short list cuts it off first. The picker must show it and let
  // the reader pick it (audit F1, HQ money path: the picker shows the
  // recommendation and allows any override).
  describe('a wallet with more covering coins than a short list holds', () => {
    const many = Array.from({ length: 12 }, (_, i) => electrsUtxo(i.toString(16), 3_000 + i * 1_000));
    const shownOutpoints = (): (string | null)[] => rows().map(rowOutpoint);

    beforeEach(async () => { await boot(many); });

    it('the recommendation is the smallest coin, and its row is shown, badged and pickable', async () => {
      expect(resolvedOutpoint()).toBe(outpointOf(many[0]));
      expect(row(many[0]).querySelector('[data-testid="utxo-recommended"]')).not.toBeNull();
      await pick(many[0]);
      expect(pickedRows()).toEqual([outpointOf(many[0])]);
    });

    it('every covering coin is a row', () => {
      expect(shownOutpoints().sort()).toEqual(many.map(outpointOf).sort());
    });
  });

  // A pin is honoured only while its coin carries what was shown when it was
  // picked (SDK drop reason 'contents-changed'). The page names the drop and
  // why, and a click must not spend the coin until the reader picks again.
  describe('contents-changed: the picked coin now carries something that was not shown', () => {
    beforeEach(async () => {
      await boot([small, large]);
      await pick(small);
      expect(pickedRows()).toEqual([outpointOf(small)]);
      net.scans.set(outpointOf(small), inscribedOutputFixture());
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection()?.reason === 'contents-changed');
    });

    it('names the dropped coin and says it now carries something that was not shown', () => {
      const notice = q('[data-testid="funding-dropped-selection"]');
      expect(notice?.getAttribute('data-reason')).toBe('contents-changed');
      expect(textOf(notice)).toBe(
        `The coin you picked, ${shortOutpointOf(small)}, now carries something that was not shown when you picked it. ` +
                `The inscription now spends ${shortOutpointOf(large)}, 40 000 sats. Choose another coin`,
      );
    });

    it('Inscribe refuses the first click unsigned and says why, and the next click signs the coin the panel names', async () => {
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null && component.droppedSelection() === null);
      expect(leather.requests).toEqual([]);

      expect(textOf(q('[data-testid="inscribe-funding-reconfirm"]'))).toContain(
        `The selected funding UTXO ${shortenOutpoint(outpointKey(small))} now carries assets that were not shown when it was selected.`,
      );
      expect(resolvedOutpoint()).toBe(outpointOf(large));

      await settle(() => fixture.detectChanges(), () => !component.repricing());

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(large)]);
    });
  });

  // A coin pinned while its scan had failed, whose row "Retry scan" then finds
  // an inscription. The picker's own scan must make the orchestrator decide
  // again; a stale 'failed' verdict would keep honouring the pin, and the click
  // could spend an inscription nobody was shown.
  describe('a pinned coin whose failed scan is retried from its row', () => {
    /** The labelled button on coin's row, or undefined while the row is not rendered (the picker hides during a UTXO re-read). */
    const rowButton = (coin: TxnOutput, label: string): HTMLButtonElement | undefined => {
      const el = rows().find((r) => rowOutpoint(r) === outpointOf(coin));
      return el ? Array.from(el.querySelectorAll('button')).find((b) => textOf(b) === label) : undefined;
    };

    beforeEach(async () => {
      await boot([small, large]);
      net.scans.set(outpointOf(small), 'ord-unavailable');
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => rowButton(small, 'Check again') !== undefined);
      await pickUncheckedAndConfirm(small);
      expect(pickedRows()).toEqual([outpointOf(small)]);

      net.scans.set(outpointOf(small), inscribedOutputFixture());
      const retry = rowButton(small, 'Check again');
      if (!retry) { throw new Error('no Check again on the pinned coin'); }
      retry.click();
      await settle(() => fixture.detectChanges(), () => component.droppedSelection()?.reason === 'contents-changed');
    });

    it('drops the pin as contents-changed and names it', () => {
      expect(q('[data-testid="funding-dropped-selection"]')?.getAttribute('data-reason')).toBe('contents-changed');
      expect(namedOutpoint(q('[data-testid=\"funding-dropped-outpoint\"]'))).toBe(outpointOf(small));
      expect(pickedRows()).toEqual(resolvedOutpoint() ? [resolvedOutpoint()] : []);
    });

    it('the next click signs nothing and asks again', async () => {
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null);
      expect(leather.requests).toEqual([]);

      expect(textOf(q('[data-testid="inscribe-funding-reconfirm"]'))).toContain(
        `The selected funding UTXO ${shortenOutpoint(outpointKey(small))} now carries assets that were not shown when it was selected.`,
      );
    });
  });

  // SEAM TEST, load-bearing: once an index stays silent, the SDK stops asking
  // about the rest of the coins (`checkCoins`). Those rows read "Not scanned"
  // while the funding verdict was taken with their content unknown. Checking
  // one from its row has to re-decide the funding, or the page keeps a verdict
  // the row beside it contradicts. Both coins are above the auto-scan ceiling,
  // so nothing but the row's own button asks about them.
  describe('a coin that was never asked about, checked from its row', () => {
    const first = electrsUtxo('a', AUTO_SCAN_MAX_VALUE_SAT + 10_000);
    const second = electrsUtxo('b', AUTO_SCAN_MAX_VALUE_SAT + 20_000);
    const bucketOf = (coin: TxnOutput): string | null => row(coin).getAttribute('data-bucket');

    /** Forget every answer of the index, which leaves the rows not scanned and the funding verdict as it is. */
    async function leaveUnasked(): Promise<void> {
      TestBed.inject(UtxoContentScanner).reset();
      await settle(() => fixture.detectChanges(), () => bucketOf(first) === 'unscanned' && bucketOf(second) === 'unscanned');
    }

    function check(coin: TxnOutput): void {
      const button = row(coin).querySelector('[data-testid="utxo-row-scan"]');
      if (!(button instanceof HTMLButtonElement)) { throw new Error(`no check on ${outpointOf(coin)}`); }
      expect(textOf(button)).toBe('Check');
      button.click();
    }

    beforeEach(async () => {
      await boot([first, second]);
      net.scans.set(outpointOf(first), 'ord-unavailable');
      net.scans.set(outpointOf(second), 'ord-unavailable');
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'warning' && !component.utxoLoading());
    });

    it('a clean answer makes it the coin the inscription spends, and the warning goes', async () => {
      await leaveUnasked();
      expect(q('[data-testid="funding-warning"]')?.getAttribute('data-cause')).toBe('unknown-content');
      expect(inscribeButton().disabled).toBe(true);

      net.scans.set(outpointOf(first), cleanOutputFixture());
      check(first);
      await settle(() => fixture.detectChanges(), () => component.fundingCta().kind === 'ready');
      expect(resolvedOutpoint()).toBe(outpointOf(first));
      expect(q('[data-testid="funding-warning"]')).toBeNull();
      await settle(() => fixture.detectChanges(), () => !inscribeButton().disabled);
    });

    it('an inscription on the picked coin drops the pick, and the notice names it', async () => {
      await pickUncheckedAndConfirm(first);
      await leaveUnasked();
      expect(component.droppedSelection()).toBeNull();

      const found = 'd'.repeat(64) + 'i0';
      net.scans.set(outpointOf(first), leavingInscriptionFixture(found));
      check(first);
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null && component.fundingCta().kind === 'notice');
      expect(q('[data-testid="funding-dropped-selection"]')?.getAttribute('data-reason')).toBe('contents-changed');
      expect(namedOutpoint(q('[data-testid="funding-dropped-outpoint"]'))).toBe(outpointOf(first));
      expect(q('[data-testid="funding-asset-notice"] [data-testid="funding-notice-assets"] a')?.getAttribute('title')).toBe(found);
      expect(leather.requests).toEqual([]);
    });
  });

  // SEAM TEST, load-bearing: the SDK re-checks a pinned coin on a fresh scan
  // right before it asks for a signature (assertPinnedContentFresh). The SDK's
  // own suite proves that against its own scan port; only this page proves it
  // holds through ordpool's UtxoContentScanner wiring. The reader never retries
  // here: the pin was taken on a failed scan, ord now finds an inscription, and
  // the click itself must refuse.
  describe('a pinned coin whose failed scan is never retried, clicked while ord now finds an inscription', () => {
    beforeEach(async () => {
      await boot([small, large]);
      net.scans.set(outpointOf(small), 'ord-unavailable');
      TestBed.inject(UtxoContentScanner).reset();
      component.retryFundingScan();
      await settle(() => fixture.detectChanges(), () =>
        rows().some((r) => rowOutpoint(r) === outpointOf(small) && textOf(r).includes('Check again')));
      await pickUncheckedAndConfirm(small);
      expect(pickedRows()).toEqual([outpointOf(small)]);
      net.scans.set(outpointOf(small), inscribedOutputFixture());
    });

    it('the click signs and broadcasts nothing, says why, and the panel names the drop', async () => {
      expect(component.droppedSelection()).toBeNull();
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null);

      expect(leather.requests).toEqual([]);
      expect(net.broadcasts).toEqual([]);
      expect(textOf(q('[data-testid="inscribe-funding-reconfirm"]'))).toContain(
        `The selected funding UTXO ${shortenOutpoint(outpointKey(small))} now carries assets that were not shown when it was selected.`,
      );
      expect(resolvedOutpoint()).not.toBe(outpointOf(small));
    });
  });

  describe('below-requirement: a raised fee rate leaves the picked coin short', () => {
    beforeEach(async () => {
      await boot([small, large]);
      await pick(small);
      expect(pickedRows()).toEqual([outpointOf(small)]);
      typeFeeRate(RAISED_RATE);
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() !== null);
    });

    it('the raised rate is one at which the picked coin cannot fund the inscription and the other coin can', () => {
      expect(row(small).querySelector('[data-testid="utxo-cant-fund"]')).not.toBeNull();
      expect(row(large).querySelector('[data-testid="utxo-cant-fund"]')).toBeNull();
    });

    it('names the dropped coin, says it no longer covers at this rate, and names the coin the inscription spends instead', () => {
      const notice = q('[data-testid="funding-dropped-selection"]');
      expect(notice?.getAttribute('data-reason')).toBe('below-requirement');
      expect(textOf(notice)).toBe(
        `The coin you picked, ${shortOutpointOf(small)}, no longer covers this inscription at ${RAISED_RATE} sat/vB. ` +
                `The inscription now spends ${shortOutpointOf(large)}, 40 000 sats. Choose another coin`,
      );
    });

    it('checks only the coin the SDK spends instead, never the dropped pick', () => {
      const dropped = component.droppedSelection();
      expect(dropped).not.toBeNull();
      expect(pickedRows()).toEqual([resolvedOutpoint()]);
      expect(pickedRows()).not.toContain(dropped ? outpointOf(dropped) : '');
    });

    it('lowering the rate again restores the pick: the notice goes, the badge returns', async () => {
      typeFeeRate(String(recommendedFeesFixture().fastestFee));
      await settle(() => fixture.detectChanges(), () => component.droppedSelection() === null);
      expect(q('[data-testid="funding-dropped-selection"]')).toBeNull();
      expect(pickedRows()).toEqual([outpointOf(small)]);
    });

    // The SDK refuses a click while the dropped pick is still pinned
    // (FundingSelectionChangedError), so nothing is signed for a coin the reader
    // never confirmed. The page releases the pin; the wallet then signs a commit
    // funded by the coin the notice names, and never by the dropped pick.
    it('Inscribe refuses the first click unsigned, releases the pick, and the next click signs the coin the notice names', async () => {
      expect(inscribeButton().disabled).toBe(false);
      await settle(() => fixture.detectChanges(), () => !component.repricing());
      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => component.fundingReconfirm() !== null && component.droppedSelection() === null);

      expect(leather.requests).toEqual([]);
      expect(textOf(q('[data-testid="inscribe-funding-reconfirm"]'))).toContain(
        `The selected funding UTXO ${shortenOutpoint(outpointKey(small))} no longer covers this action at the current fee rate.`,
      );
      expect(resolvedOutpoint()).toBe(outpointOf(large));

      await settle(() => fixture.detectChanges(), () => !component.repricing());

      inscribeButton().click();
      await settle(() => fixture.detectChanges(), () => net.requested.includes('http://electrs.test/api/txs/test'));
      expect(leather.requests.map((r) => inputOutpoint(r.psbt, r.signAtIndex))).toEqual([outpointOf(large)]);
    });
  });
});
