// The viewer reads the cat number through the SDK's lookupCatNumber, observed
// here; parseCatId and defaultCoinLink are the SDK's real ones. The barrel
// drags browser-only deps into jest, so the rest comes from /core.
const lookupCatNumber = jest.fn();
jest.mock('ordpool-sdk', () => ({
  ...jest.requireActual('ordpool-sdk/core'),
  lookupCatNumber: (...args: unknown[]) => lookupCatNumber(...args),
}));

import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Cat21ParserService, ParsedCat21 } from 'ordpool-parser';

import { Cat21ViewerComponent } from './cat21-viewer.component';
import { CapitalizeFirstPipe } from './capitalize-first.pipe';
import { NoSanitizePipe } from '../../../../shared/pipes/no-sanitize.pipe';
import { cat21Config } from '../../../../services/ordinals/sdk-tokens';

// Cat #0, the genesis cat: mainnet tx 98316dcb…3892, nLockTime 21. The block
// hash seeds the artwork only; any 64-hex value renders a cat.
const TXID = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892';
const CAT21_ORD = 'https://cat21-ord.test';

function cat(confirmed: boolean): ParsedCat21 {
  const parsed = Cat21ParserService.parse({
    txid: TXID, locktime: 21, weight: 800, fee: 1000,
    status: confirmed ? { block_hash: '0000000000000000000315fd3b3a7e8f64b5c4e1e2d4f1c8b7a6e5d4c3b2a190' } : {},
  });
  if (!parsed) { throw new Error('fixture is not a CAT-21 mint'); }
  return parsed;
}

async function render(parsed: ParsedCat21, opts: { minimal?: boolean; showDetails?: boolean } = {}): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    declarations: [Cat21ViewerComponent, NoSanitizePipe],
    imports: [CapitalizeFirstPipe],
    providers: [{ provide: cat21Config, useValue: { cat21OrdApiUrl: CAT21_ORD } }],
    schemas: [NO_ERRORS_SCHEMA],
  });
  const fixture = TestBed.createComponent(Cat21ViewerComponent);
  fixture.componentInstance.showDetails = opts.showDetails ?? true;
  fixture.componentInstance.minimal = opts.minimal ?? false;
  fixture.componentInstance.parsedCat21 = parsed;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const sentence = (root: HTMLElement): string =>
  (root.querySelector('[data-testid="cat21-mint-sentence"]')?.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim();

describe('Cat21ViewerComponent: what the transaction did with its cat, in its tense', () => {
  beforeEach(() => lookupCatNumber.mockReset());
  afterEach(() => TestBed.resetTestingModule());

  it('unconfirmed: will mint a cat once it confirms, and nobody is asked for a number', async () => {
    const root = await render(cat(false));
    expect(sentence(root)).toBe('This transaction will mint a cat once it confirms.');
    expect(lookupCatNumber).not.toHaveBeenCalled();
  });

  it('confirmed: minted Cat #N, linked to its cat21.space page, the number from cat21-ord by the mint txid', async () => {
    lookupCatNumber.mockResolvedValue(0);
    const root = await render(cat(true));
    expect(sentence(root)).toBe('This transaction minted Cat #0.');
    const link = root.querySelector('[data-testid="cat21-mint-sentence"] a');
    expect(link?.getAttribute('href')).toBe('https://cat21.space/cat/0');
    expect(link?.getAttribute('rel')).toBe('noopener');
    expect(lookupCatNumber).toHaveBeenCalledTimes(1);
    expect(lookupCatNumber.mock.calls[0][0]).toBe(CAT21_ORD);
    expect(lookupCatNumber.mock.calls[0][1]).toBe(TXID);
  });

  it('confirmed, cat21-ord has no number: it still minted a cat, and says the number could not be looked up', async () => {
    lookupCatNumber.mockResolvedValue(null);
    const root = await render(cat(true));
    expect(sentence(root)).toBe('This transaction minted a cat. Its number could not be looked up.');
  });

  it('confirmed, while the number loads: a loader, no sentence that changes afterwards', async () => {
    lookupCatNumber.mockReturnValue(new Promise(() => undefined));
    const root = await render(cat(true));
    expect(sentence(root)).toBe('');
    expect(root.querySelector('[data-testid="cat21-mint-sentence"] .skeleton-loader')).not.toBeNull();
  });

  // The unconfirmed notice uses a readable notice box: in ordpool's theme
  // alert-info renders dark brown on light orange (8.1:1, measured in a
  // browser), alert-dark rendered white on light grey (about 1.4:1).
  it('the unconfirmed notice uses the readable alert-info box', async () => {
    const root = await render(cat(false));
    const notice = root.querySelector('[data-testid="cat21-unconfirmed-notice"]');
    expect(notice?.classList.contains('alert-info')).toBe(true);
    expect(notice?.classList.contains('alert-dark')).toBe(false);
    expect((notice?.textContent ?? '').replace(/\s+/g, ' ')).toContain('The CAT-21 artwork and traits will be revealed once the transaction is included in a block.');
  });

  it('a thumbnail (minimal) and a view without details carry no sentence and ask nobody', async () => {
    expect(sentence(await render(cat(true), { minimal: true }))).toBe('');
    TestBed.resetTestingModule();
    expect(sentence(await render(cat(true), { showDetails: false }))).toBe('');
    expect(lookupCatNumber).not.toHaveBeenCalled();
  });
});
