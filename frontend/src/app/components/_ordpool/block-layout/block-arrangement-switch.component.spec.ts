import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { defaultEnv, StateService } from '@app/services/state.service';
import { StorageService } from '@app/services/storage.service';
import { BlockArrangementSwitchComponent } from './block-arrangement-switch.component';
import { BLOCK_ARRANGEMENT_PREFERENCE, BlockArrangementService } from './block-arrangement.service';

function render(stored?: string) {
  const map = new Map<string, string>(stored === undefined ? [] : [[BLOCK_ARRANGEMENT_PREFERENCE.key, stored]]);
  TestBed.configureTestingModule({
    imports: [BlockArrangementSwitchComponent],
    providers: [
      provideRouter([]),
      { provide: StateService, useValue: { env: { ...defaultEnv }, network: '' } },
      { provide: StorageService, useValue: { getValue: (k: string) => map.get(k) ?? null, setValue: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) } },
    ],
  });
  const fixture = TestBed.createComponent(BlockArrangementSwitchComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const button = (a: string) => root.querySelector(`[data-testid="block-arrangement-${a}"]`) as HTMLButtonElement;
  const pressed = () => ['block', 'fee', 'bitmap'].filter((a) => button(a).getAttribute('aria-pressed') === 'true');
  return { fixture, root, map, button, pressed, service: TestBed.inject(BlockArrangementService) };
}

describe('BlockArrangementSwitchComponent', () => {
  it('offers the three arrangements and marks block order by default', () => {
    const { button, pressed } = render();
    expect(['block', 'fee', 'bitmap'].map((a) => button(a).textContent?.trim())).toEqual(['Block order', 'Fee rate', 'Bitmap']);
    expect(pressed()).toEqual(['block']);
  });

  it('marks the reader\'s stored arrangement', () => {
    expect(render('bitmap').pressed()).toEqual(['bitmap']);
  });

  it('sets the arrangement for every view and keeps it, then forgets it on block order', () => {
    const { fixture, button, pressed, map, service } = render();
    button('fee').click();
    fixture.detectChanges();
    expect(service.arrangement).toBe('fee');
    expect(map.get(BLOCK_ARRANGEMENT_PREFERENCE.key)).toBe('fee');
    expect(pressed()).toEqual(['fee']);
    button('block').click();
    fixture.detectChanges();
    expect(service.arrangement).toBe('block');
    expect(map.has(BLOCK_ARRANGEMENT_PREFERENCE.key)).toBe(false);
  });

  it('follows a change made by another view', () => {
    const { fixture, pressed, service } = render();
    service.set('bitmap');
    fixture.detectChanges();
    expect(pressed()).toEqual(['bitmap']);
  });

  it('links the "?" to the article', () => {
    const link = render().root.querySelector('[data-testid="block-arrangement-explain"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/block-arrangement');
  });
});
