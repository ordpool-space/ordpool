import { ChangeDetectorRef, SimpleChange } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { ActiveFilter } from '@app/shared/filters.utils';
import { StateService } from '@app/services/state.service';
import { BlockFiltersComponent } from './block-filters.component';

// The chips offered on a block follow ORDPOOL_FLAG_WINDOWS (ordpool-parser):
// a filter that cannot match anything there is not offered, and a filter the
// reader chose stays chosen, ignored, until a block where it can match.

function setUp(filters: string[], blockHeight: number | null, network = '') {
  const goggles = new BehaviorSubject<ActiveFilter>({ mode: 'or', filters, gradient: 'fee' });
  const state = { activeGoggles$: goggles, network } as unknown as StateService;
  const chips = new BlockFiltersComponent(state, { markForCheck: () => undefined } as unknown as ChangeDetectorRef);
  const emitted: ActiveFilter[] = [];
  chips.onFilterChanged.subscribe((f: ActiveFilter | null) => f && emitted.push(f));
  chips.blockHeight = blockHeight;
  chips.ngOnInit();
  chips.ngOnChanges({ blockHeight: new SimpleChange(undefined, blockHeight, true) });
  return { chips, goggles, emitted };
}

describe('BlockFiltersComponent flag windows', () => {
  it('offers no chip for a flag that cannot be meaningful on the block, and offers it from its first block', () => {
    expect(setUp([], 767_429).chips.disabledFilters['ordpool_inscription']).toBe(true);
    expect(setUp([], 767_430).chips.disabledFilters['ordpool_inscription']).toBeUndefined();
    expect(setUp([], 839_999).chips.disabledFilters['ordpool_rune']).toBe(true);
    expect(setUp([], 840_000).chips.disabledFilters['ordpool_rune']).toBeUndefined();
  });

  it('offers Labitbu only in its mint window, never in the mempool', () => {
    expect(setUp([], 908_100).chips.disabledFilters['ordpool_labitbu']).toBeUndefined();
    expect(setUp([], 980_000).chips.disabledFilters['ordpool_labitbu']).toBe(true);
    expect(setUp([], null).chips.disabledFilters['ordpool_labitbu']).toBe(true);
    // open windows apply in the mempool
    expect(setUp([], null).chips.disabledFilters['ordpool_inscription']).toBeUndefined();
  });

  it.each(['testnet', 'testnet4', 'signet', 'regtest'])('offers every chip at any height on %s, whose blocks the windows do not count', (network) => {
    expect(setUp([], 150, network).chips.disabledFilters).toEqual({});
    expect(setUp([], null, network).chips.disabledFilters).toEqual({});
  });

  it('ignores a chosen filter where it cannot match, and keeps it chosen when another chip is clicked', () => {
    const { chips, goggles, emitted } = setUp(['ordpool_inscription'], 300_000);
    expect(chips.activeFilters).toEqual([]);
    expect(emitted[emitted.length - 1].filters).toEqual([]);
    chips.toggleFilter('ordpool_counterparty');
    expect(emitted[emitted.length - 1].filters).toEqual(['ordpool_counterparty']);
    expect(goggles.value.filters).toEqual(['ordpool_counterparty', 'ordpool_inscription']);
  });

  it('applies the kept filter again on a block where it can match', () => {
    const { chips } = setUp(['ordpool_inscription'], 300_000);
    chips.blockHeight = 800_000;
    chips.ngOnChanges({ blockHeight: new SimpleChange(300_000, 800_000, false) });
    expect(chips.activeFilters).toEqual(['ordpool_inscription']);
  });
});
