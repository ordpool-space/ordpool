/**
 * @test-kind unit
 * Real:   Cat21MintComponent with its production template; ordpool-sdk loaded for real and wired the way app.module.ts wires it (Cat21MintOrchestrator, UtxoContentScanner, Cat21Service, Cat21ApiService, WalletService)
 * Faked:  fetch: electrs /api/address/:a/utxo (electrsConfirmedUtxoFixture, ordpool-sdk/testing, captured), ord and cat21-ord /output (the SDK's cleanOutputFixture with its ord sat_ranges replaced by N common-sat ranges, in one case followed by the first sat of rareSatOutputFixture); WalletService storage; Leather's window.LeatherProvider; StateService.recommendedFees$ -> recommendedFeesFixture (ordpool-sdk); mempool's SeoService and relativeUrl pipe
 * Proves: through ordpool's own wiring of the pinned SDK, a coin is checked to its last sat range however many it has: a clean coin with 3,000 ranges funds the mint quietly, and the same coin with a rare sat in its very last range is known to carry it, named on its row, never spent quietly
 *
 * Seam for the SDK's rare-sat check on fragmented coins (audit B3). The SDK's own classifier spec
 * proves the classification; this proves what ordpool.space DOES with it on the
 * money path, which only a consumer can show. Load-bearing: do not drop it as a
 * duplicate of the SDK test.
 */
import { AssetConsentComponent } from '../asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import * as fs from 'fs';
import * as path from 'path';
import { of } from 'rxjs';

import { WalletInfo } from 'ordpool-sdk';

import { SeoService } from '../../../services/seo.service';
import { StateService } from '../../../services/state.service';
import {
  electrsUtxo, FakeNetwork, installLeatherSigner, outpointOf, sdkProviders, separateAddressLeatherWallet, settle,
} from '../funding-panel.spec-harness';
import { Cat21MintComponent } from './cat21-mint.component';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { cleanOutputFixture, rareSatOutputFixture, recommendedFeesFixture } from 'ordpool-sdk/testing';

/** mempool's router-prefix pipe; identity here, the funding panel only reads the link target. */
@Pipe({ name: 'relativeUrl' })
class RelativeUrlStubPipe implements PipeTransform {
  transform(url: string): string { return url; }
}

/**
 * The clean fixture with `n` one-sat ranges. They start one sat after the
 * fixture's own range, in the middle of a block (around block 200), so no
 * range holds a block's first sat: every sat is common. `last` is appended as
 * the coin's last range.
 */
function coinWithRanges(n: number, last?: [number, number]) {
  const fixture = cleanOutputFixture();
  const base = fixture.ord.sat_ranges[0][0] + 1;
  const ranges = Array.from({ length: n }, (_, i): [number, number] => [base + i * 3, base + i * 3 + 1]);
  fixture.ord.sat_ranges = last ? [...ranges, last] : ranges;
  return fixture;
}

describe('Cat21MintComponent, a coin of many sat ranges (real ordpool-sdk)', () => {
  let net: FakeNetwork;
  let fixture: ComponentFixture<Cat21MintComponent>;
  let component: Cat21MintComponent;
  let wallet: WalletInfo;
  let leather: ReturnType<typeof installLeatherSigner>;
  const coin = electrsUtxo('c', 40_000);
  const realFetch = globalThis.fetch;

  afterEach(() => {
    fixture?.destroy();
    leather?.uninstall();
    globalThis.fetch = realFetch;
  });

  /** Boot the page for a separate-address Leather wallet holding one coin with `ranges` sat ranges, then `last`; settle past scanning. */
  async function boot(ranges: number, last?: [number, number]): Promise<void> {
    wallet = separateAddressLeatherWallet();
    leather = installLeatherSigner();
    net = new FakeNetwork();
    net.utxosByAddress.set(wallet.paymentAddress, [coin]);
    net.scans.set(outpointOf(coin), coinWithRanges(ranges, last));
    net.install();
    TestBed.configureTestingModule({
      declarations: [Cat21MintComponent, AssetConsentComponent, AssetCountsComponent, AssetListComponent, ShortenStringPipe],
      imports: [CommonModule, ReactiveFormsModule, FormsModule, RelativeUrlStubPipe],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        ...sdkProviders(wallet),
        { provide: StateService, useValue: { recommendedFees$: of(recommendedFeesFixture()), conversions$: of(null), fiatCurrency$: of('USD') } },
        { provide: SeoService, useValue: { setTitle: () => undefined, setDescription: () => undefined } },
      ],
    }).overrideComponent(Cat21MintComponent, {
      set: { template: fs.readFileSync(path.join(__dirname, 'cat21-mint.component.html'), 'utf8') },
    });
    fixture = TestBed.createComponent(Cat21MintComponent);
    component = fixture.componentInstance;
    await settle(() => fixture.detectChanges(), () => component.fundingCta().kind !== 'scanning' && !component.utxoLoading());
  }

  const mintButton = (): HTMLButtonElement => {
    const b = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="mint-cat-button"]');
    if (!(b instanceof HTMLButtonElement)) { throw new Error('mint button not rendered'); }
    return b;
  };

  it('a clean coin of 3,000 ranges funds the mint quietly: ready, CTA enabled', async () => {
    await boot(3_000);
    expect(component.fundingCta().kind).toBe('ready');
    expect(mintButton().disabled).toBe(false);
  });

  it('the same coin with a rare sat in its last range: the sat is found and named, never spent quietly', async () => {
    const rare = rareSatOutputFixture().ord.sat_ranges[0][0];
    await boot(3_000, [rare, rare + 1]);
    expect(component.fundingCta().kind).not.toBe('ready');
    component.openCoinList();
    fixture.detectChanges();
    const link = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="utxo-row-assets"] [data-testid="utxo-rare-sat-link"]');
    expect(link?.getAttribute('title')).toContain(String(rare));
  });
});
