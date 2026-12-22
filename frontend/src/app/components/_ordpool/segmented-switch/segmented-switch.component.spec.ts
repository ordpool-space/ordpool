import { TestBed } from '@angular/core/testing';
import { SegmentedOption, SegmentedSwitchComponent } from './segmented-switch.component';

type Pick = 'a' | 'b' | 'c';
const options: SegmentedOption<Pick>[] = [
  { value: 'a', label: 'Alpha', testId: 'pick-a' },
  { value: 'b', label: 'Beta', testId: 'pick-b' },
  { value: 'c', label: 'Gamma', testId: 'pick-c', disabled: true },
];

function render(value: Pick) {
  const fixture = TestBed.createComponent(SegmentedSwitchComponent<Pick>);
  fixture.componentRef.setInput('options', options);
  fixture.componentRef.setInput('value', value);
  fixture.componentRef.setInput('ariaLabel', 'Choice');
  fixture.detectChanges();
  const picked: Pick[] = [];
  fixture.componentInstance.valueChange.subscribe((v) => picked.push(v));
  const root = fixture.nativeElement as HTMLElement;
  const button = (id: string) => root.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
  return { fixture, root, picked, button };
}

describe('SegmentedSwitchComponent', () => {
  it('shows every option in order and marks the chosen one', () => {
    const { root, button } = render('b');
    expect([...root.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(button('pick-b').getAttribute('aria-pressed')).toBe('true');
    expect(button('pick-b').classList.contains('active')).toBe(true);
    expect(button('pick-a').getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Choice');
  });

  it('reports another option when it is clicked', () => {
    const { picked, button } = render('b');
    button('pick-a').click();
    expect(picked).toEqual(['a']);
  });

  it('reports nothing for the chosen option or a disabled one', () => {
    const { picked, button } = render('b');
    button('pick-b').click();
    expect(button('pick-c').disabled).toBe(true);
    button('pick-c').dispatchEvent(new MouseEvent('click'));
    expect(picked).toEqual([]);
  });
});
