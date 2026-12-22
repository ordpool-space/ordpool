import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { defaultEnv, StateService } from '@app/services/state.service';
import { StorageService } from '@app/services/storage.service';
import { BlockLayoutSwitchComponent } from './block-layout-switch.component';
import { BLOCK_LAYOUT_PREFERENCE, BlockLayoutService } from './block-layout.service';

function render(stored?: string) {
  const map = new Map<string, string>(stored === undefined ? [] : [[BLOCK_LAYOUT_PREFERENCE.key, stored]]);
  TestBed.configureTestingModule({
    imports: [BlockLayoutSwitchComponent],
    providers: [
      provideRouter([]),
      { provide: StateService, useValue: { env: { ...defaultEnv }, network: '' } },
      { provide: StorageService, useValue: { getValue: (k: string) => map.get(k) ?? null, setValue: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) } },
    ],
  });
  const fixture = TestBed.createComponent(BlockLayoutSwitchComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const select = root.querySelector('[data-testid="block-layout-select"]') as HTMLSelectElement;
  const pick = (value: string) => {
    select.value = value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  return { fixture, root, map, select, pick, service: TestBed.inject(BlockLayoutService) };
}

describe('BlockLayoutSwitchComponent', () => {
  it('lists the three layouts under a label, block order chosen by default', () => {
    const { root, select } = render();
    expect([...select.options].map((o) => [o.value, o.textContent?.trim()])).toEqual([['block', 'Block order'], ['fee', 'Fee rate'], ['bitmap', 'Bitmap']]);
    expect(select.value).toBe('block');
    const label = root.querySelector('label') as HTMLLabelElement;
    expect(label.textContent?.trim()).toBe('Layout');
    expect(label.htmlFor).toBe(select.id);
  });

  it('shows the reader\'s stored layout', () => {
    expect(render('bitmap').select.value).toBe('bitmap');
  });

  it('sets the layout for every view and keeps it, then forgets it on block order', () => {
    const { pick, select, map, service } = render();
    pick('fee');
    expect(service.layout).toBe('fee');
    expect(map.get(BLOCK_LAYOUT_PREFERENCE.key)).toBe('fee');
    expect(select.value).toBe('fee');
    pick('block');
    expect(service.layout).toBe('block');
    expect(map.has(BLOCK_LAYOUT_PREFERENCE.key)).toBe(false);
  });

  it('follows a change made by another view', () => {
    const { fixture, select, service } = render();
    service.set('bitmap');
    fixture.detectChanges();
    expect(select.value).toBe('bitmap');
  });

  it('gives each list on a page its own id', () => {
    const first = render().select.id;
    const second = TestBed.createComponent(BlockLayoutSwitchComponent);
    second.detectChanges();
    const other = (second.nativeElement as HTMLElement).querySelector('select') as HTMLSelectElement;
    expect(other.id).not.toBe(first);
    expect((second.nativeElement as HTMLElement).querySelector('label')?.htmlFor).toBe(other.id);
  });

  it('links the "?" to the article', () => {
    const link = render().root.querySelector('[data-testid="block-layout-explain"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/block-layout');
  });
});
