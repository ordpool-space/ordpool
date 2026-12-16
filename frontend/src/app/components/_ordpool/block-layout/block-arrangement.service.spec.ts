import { TestBed } from '@angular/core/testing';
import { StorageService } from '@app/services/storage.service';
import { BLOCK_ARRANGEMENT_PREFERENCE, BlockArrangementService } from './block-arrangement.service';
import { BlockArrangement } from './block-arrangement';

function create(stored?: string) {
  const map = new Map<string, string>(stored === undefined ? [] : [['ordpool-block-arrangement-preference', stored]]);
  TestBed.configureTestingModule({
    providers: [{
      provide: StorageService,
      useValue: { getValue: (k: string) => map.get(k) ?? null, setValue: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) },
    }],
  });
  return { service: TestBed.inject(BlockArrangementService), map };
}

describe('BlockArrangementService', () => {
  it('starts with block order and stores nothing', () => {
    const { service, map } = create();
    expect(service.arrangement).toBe('block');
    expect(map.size).toBe(0);
  });

  it('starts with the reader\'s stored choice', () => {
    expect(create('bitmap').service.arrangement).toBe('bitmap');
  });

  it('ignores a broken stored value', () => {
    expect(create('mondrian').service.arrangement).toBe('block');
  });

  it('tells every view about a change, and keeps it under its key', () => {
    const { service, map } = create();
    const seen: BlockArrangement[] = [];
    service.arrangement$.subscribe((a) => seen.push(a));
    service.set('fee');
    service.set('fee');
    expect(seen).toEqual(['block', 'fee']);
    expect(map.get(BLOCK_ARRANGEMENT_PREFERENCE.key)).toBe('fee');
  });

  it('forgets the choice when the reader goes back to block order', () => {
    const { service, map } = create('fee');
    service.set('block');
    expect(map.size).toBe(0);
  });
});
