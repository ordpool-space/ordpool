import { ChangeDetectorRef, SimpleChange } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { AssetConsent, assetConsentRequest, AssetConsentRequest, namedAssetLines, NamedAsset, Network, shortenIdentifier, ToldSentence } from 'ordpool-sdk';
import { AssetCountsComponent, AssetListComponent } from '../asset-list/asset-list.component';
import { AssetConsentComponent } from './asset-consent.component';

/**
 * The confirmations, with requests built by the SDK's own
 * `assetConsentRequest`: whoever ticks a box that counts assets can open the
 * list of exactly those assets beside it.
 */
describe('AssetConsentComponent', () => {
  let fixture: ComponentFixture<AssetConsentComponent>;
  let handed: AssetConsent[][];

  const inscriptionId = (n: number): string => n.toString(16).padStart(64, '0') + 'i0';
  const inscription = (n: number): NamedAsset => ({ kind: 'inscription', id: inscriptionId(n), name: `Inscription ${inscriptionId(n)}`, link: { kind: 'inscription', ref: inscriptionId(n) } });
  const rareSat = (n: number): NamedAsset => ({ kind: 'rare-sat', id: `${n}`, name: `the rare sat ${n}`, link: { kind: 'sat', ref: `${n}` } });
  const range = (from: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i);
  const fee = { kind: 'fee' as const, vout: null, script: null, address: null };
  const recipient = { kind: 'recipient' as const, vout: 0, script: '0014' + '11'.repeat(20), address: 'bcrt1qzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3hje8rl' };
  type Destination = typeof fee | typeof recipient;

  const request = (goes: [NamedAsset, Destination][], more: NamedAsset[] | null = null): AssetConsentRequest => assetConsentRequest({
    network: Network.Regtest, action: 'inscribe', role: 'sat-source', outpoint: 'a'.repeat(64) + ':0', reason: 'action-input-carries-assets',
    items: goes.map(([a, destination]) => ({ kind: a.kind, text: a.name, id: a.id, link: a.link, destination })),
    unchecked: null, moreRareSats: more ? { items: more, destinations: [recipient, fee] } : null, reinscription: null,
  });

  function show(requests: AssetConsentRequest[], landingInfo: ToldSentence[] = [], lead: ToldSentence | null = null): void {
    const c = fixture.componentInstance;
    const before = c.requests;
    c.requests = requests; c.landingInfo = landingInfo; c.lead = lead;
    c.ngOnChanges({ requests: new SimpleChange(before, requests, false) });
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
  }

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const all = (selector: string, root: Element = el()): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const flat = (e: Element | null): string => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const hrefs = (list: Element): (string | null)[] => all('li a', list).map((a) => a.getAttribute('href'));
  const box = (i = 0): HTMLInputElement => el().querySelector(`[data-testid="consent-consent-check-${i}"]`) as HTMLInputElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [CommonModule], declarations: [AssetConsentComponent, AssetCountsComponent, AssetListComponent] }).compileComponents();
    fixture = TestBed.createComponent(AssetConsentComponent);
    handed = [];
    fixture.componentInstance.consentsChange.subscribe((c) => handed.push(c));
  });

  it('a confirmation ends with the question: destroyed, the component hands over an empty list', () => {
    show([request([[inscription(1), fee]])]);
    box().click();
    expect(handed.map((c) => c.length)).toEqual([1]);
    fixture.destroy();
    expect(handed.map((c) => c.length)).toEqual([1, 0]);
  });

  it('destroyed without a tick, it reports nothing: the page holds no confirmation', () => {
    show([request([[inscription(1), fee]])]);
    fixture.destroy();
    expect(handed).toEqual([]);
  });

  it('two destinations: each counting statement is followed by the list of its own assets, never a merged one', () => {
    const toRecipient = range(1, 12).map(inscription);
    const toMiner = range(101, 11).map(inscription);
    const req = request([...toRecipient.map((a): [NamedAsset, Destination] => [a, recipient]), ...toMiner.map((a): [NamedAsset, Destination] => [a, fee])]);
    show([req]);

    const statements = all('[data-testid="consent-consent-statement"]');
    expect(statements.map((s) => (s.textContent ?? '').trim())).toEqual(req.statements);
    expect(statements).toHaveLength(2);
    const lists = statements.map((s) => s.nextElementSibling as HTMLElement);
    expect(lists.map((l) => flat(l.querySelector('summary')))).toEqual(['12 inscriptions', '11 inscriptions']);
    expect(hrefs(lists[0])).toEqual(namedAssetLines(toRecipient).map((l) => l.href));
    expect(hrefs(lists[1])).toEqual(namedAssetLines(toMiner).map((l) => l.href));
    expect(all('[data-testid="asset-list-more"]')).toHaveLength(0);
  });

  it('opening a list never ticks the box: the list stands outside every label', () => {
    show([request(range(1, 12).map((n): [NamedAsset, Destination] => [inscription(n), fee]))]);
    const summary = el().querySelector('summary') as HTMLElement;
    expect(summary.closest('label')).toBeNull();
    summary.click();
    fixture.detectChanges();
    expect(box().checked).toBe(false);
    expect(handed).toEqual([]);
    // The statement itself is the box's label.
    (el().querySelector('[data-testid="consent-consent-statement"]') as HTMLElement).click();
    fixture.detectChanges();
    expect(box().checked).toBe(true);
    expect(handed).toHaveLength(1);
  });

  it('a list that does not hold every rare sat of the coin says so', () => {
    const listed = range(1, 12).map(rareSat);
    show([request([], listed)]);
    expect(flat(el().querySelector('summary'))).toBe('more than 12 rare sats');
    expect(flat(el().querySelector('[data-testid="asset-list-more"]'))).toBe('This coin carries more rare sats than listed here.');
    expect(all('li', el())).toHaveLength(12);
    // Beside the closed list, not inside it: nobody has to open it to learn that it is not all.
    expect(el().querySelector('[data-testid="asset-list-more"]')?.closest('details')).toBeNull();
  });

  it('the box comes after every statement and list it confirms', () => {
    show([request([...range(1, 12).map((n): [NamedAsset, Destination] => [inscription(n), recipient]), ...range(101, 11).map((n): [NamedAsset, Destination] => [inscription(n), fee])])]);
    const told = all('[data-testid="consent-consent-0"] [data-testid="consent-consent-statement"], [data-testid="consent-consent-0"] [data-testid="asset-list"]');
    expect(told).toHaveLength(4);
    for (const e of told) { expect(e.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); }
  });

  it('a statement that names everything has no list', () => {
    show([request([[rareSat(1), fee]])]);
    expect(all('[data-testid="consent-consent-statement"]')).toHaveLength(1);
    expect(all('[data-testid="asset-list"]')).toHaveLength(0);
  });

  it('a statement with a shortened inscription id has the full one beside it: in the tooltip, and behind a link for a phone', () => {
    show([request([[inscription(1), fee]])]);
    const statement = el().querySelector('[data-testid="consent-consent-statement"]') as HTMLElement;
    expect(flat(statement)).toBe(`I know that Inscription ${shortenIdentifier(inscriptionId(1))} goes to the miner as fee and is lost.`);
    const links = all('li a', statement.nextElementSibling as HTMLElement);
    expect(links.map((a) => [a.title, a.getAttribute('href')])).toEqual([[inscriptionId(1), namedAssetLines([inscription(1)])[0].href]]);
  });

  it('the information lines and the lead carry the lists of their counts', () => {
    const items = range(1, 12).map(inscription);
    const told = (text: string): ToldSentence => ({ text, counts: [{ label: '12 inscriptions', kind: 'inscription', items, complete: true }] });
    show([request([[inscription(1), fee]])], [told('Info about 12 inscriptions.'), { text: 'Nothing counted.', counts: [] }], told('Lead about 12 inscriptions.'));
    const info = all('.asset-consent-info > li');
    expect(info.map((li) => all('[data-testid="asset-list"]', li).length)).toEqual([1, 0]);
    expect(hrefs(info[0])).toHaveLength(12);
    expect(hrefs(el().querySelector('.asset-consent-lead') as HTMLElement)).toHaveLength(12);
  });

  // asset-consent-stale: one asset exchanged for another at the same count is
  // another request with the same words.
  it('a changed request starts unticked with its new list, and going back to the old one brings no tick back', () => {
    const goes = (ids: number[]): AssetConsentRequest => request(ids.map((n): [NamedAsset, Destination] => [inscription(n), fee]));
    const before = goes(range(1, 12));
    const after = goes([...range(1, 11), 99]);
    expect(after.statements).toEqual(before.statements);
    show([before]);
    box().click();
    fixture.detectChanges();
    expect(handed).toEqual([[{ token: before.token }]]);

    show([after]);
    expect(box().checked).toBe(false);
    expect(handed[handed.length - 1]).toEqual([]);
    expect(hrefs(el())).toContain(namedAssetLines([inscription(99)])[0].href);
    expect(hrefs(el())).not.toContain(namedAssetLines([inscription(12)])[0].href);

    show([before]);
    expect(box().checked).toBe(false);
    expect(handed[handed.length - 1]).toEqual([]);
  });

  it('an opened list stays open while the same request renders again', () => {
    const goes = (): AssetConsentRequest => request(range(1, 12).map((n): [NamedAsset, Destination] => [inscription(n), fee]));
    show([goes()]);
    (el().querySelector('details') as HTMLDetailsElement).open = true;
    show([goes()]);
    expect((el().querySelector('details') as HTMLDetailsElement).open).toBe(true);
  });
});
