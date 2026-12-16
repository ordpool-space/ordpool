import { of, Subject } from 'rxjs';
import { UntypedFormBuilder } from '@angular/forms';
import { SearchFormComponent } from './search-form.component';

/**
 * The search typeahead does not ask for address completions: rbitcoin, the
 * Esplora upstream, has no `/address-prefix` route. A full address still
 * resolves through the address regex, without any lookup.
 *
 * The component is built directly; its services are replaced at their
 * boundary and record what is asked of them.
 */
// A synthetic P2WPKH address: its hash is sha256('ordpool e2e paging: an address without transactions'), first 20 bytes; no key exists for it.
const ADDRESS = 'bc1qpdld3l8zk35tux47c4td3ucf7l95e0gg4hxzel';

function setup() {
  const prefixCalls: string[] = [];
  const electrs = {
    getAddressesByPrefix$: jest.fn((p: string) => { prefixCalls.push(p); return of(['bc1qprefixmatch']); }),
  };
  const state = {
    env: { LIGHTNING: false },
    networkChanged$: new Subject<string>(),
    searchFocus$: new Subject<void>(),
    searchText$: new Subject<string>(),
    networkSupportsLightning: () => false,
    latestBlockHeight: 980_000,
  };
  const api = { listPools$: jest.fn(() => of({ pools: [] })), lightningSearch$: jest.fn() };
  const router = { events: new Subject() };
  const c = new SearchFormComponent(
    new UntypedFormBuilder(), router as any, {} as any, state as any,
    electrs as any, api as any, { transform: (u: string) => u } as any, { nativeElement: { contains: () => true } } as any,
  );
  c.ngOnInit();
  return { c, prefixCalls };
}

describe('SearchFormComponent without address-prefix completion', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // typeAhead$ emits once at once (results still empty) and again after the
  // 200 ms debounce with the lookups' answers; the last emission is the one
  // the dropdown shows.
  async function typeAhead(text: string) {
    const { c, prefixCalls } = setup();
    const seen: any[] = [];
    const sub = c.typeAhead$.subscribe((r) => seen.push(r));
    c.searchForm.get('searchText').setValue(text);
    await jest.advanceTimersByTimeAsync(250);
    sub.unsubscribe();
    const forText = seen.filter((r) => r.searchText === text);
    expect(forText.length).toBeGreaterThanOrEqual(2);
    return { r: forText[forText.length - 1], prefixCalls };
  }

  it('a partial address asks for no completion and lists none', async () => {
    const { r, prefixCalls } = await typeAhead('bc1qpdld');
    expect(prefixCalls).toEqual([]);
    expect(r.addresses).toEqual([]);
  });

  it('a full address is still recognised as an address', async () => {
    const { r, prefixCalls } = await typeAhead(ADDRESS);
    expect(prefixCalls).toEqual([]);
    expect(r.address).toBe(true);
  });
});
