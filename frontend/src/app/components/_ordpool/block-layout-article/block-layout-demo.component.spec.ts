import { TestBed } from '@angular/core/testing';
import { BlockLayoutDemoComponent, DEMO_STEP_MS } from './block-layout-demo.component';

function render() {
  TestBed.configureTestingModule({ imports: [BlockLayoutDemoComponent] });
  const fixture = TestBed.createComponent(BlockLayoutDemoComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const click = (id: string) => { (root.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click(); fixture.detectChanges(); };
  const wait = (steps: number) => { jest.advanceTimersByTime(steps * DEMO_STEP_MS); fixture.detectChanges(); };
  const squares = () => root.querySelectorAll('.square').length;
  const current = () => root.querySelector('.square.current')?.getAttribute('data-number');
  return { fixture, root, click, wait, squares, current };
}

/** The demo's own intervals still running; Angular's timers count in jest.getTimerCount() too. */
function runningIntervals(started: jest.SpyInstance, stopped: jest.SpyInstance): number {
  const ours = started.mock.calls.flatMap((call, i) => (call[1] === DEMO_STEP_MS ? [started.mock.results[i].value] : []));
  const ended = stopped.mock.calls.map((call) => call[0]);
  return ours.filter((id) => !ended.includes(id)).length;
}

describe('BlockLayoutDemoComponent', () => {
  let started: jest.SpyInstance;
  let stopped: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    started = jest.spyOn(globalThis, 'setInterval');
    stopped = jest.spyOn(globalThis, 'clearInterval');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('starts complete and stands still', () => {
    const { squares, wait } = render();
    expect(squares()).toBe(15);
    wait(3);
    expect(squares()).toBe(15);
  });

  it('writes sizes as counts, rates without needless decimals, and values in sats when small, in BTC when large', () => {
    const { root } = render();
    const row = (n: number) => [...root.querySelectorAll(`[data-testid="demo-row-${n}"] td`)].map((td) => (td.textContent as string).trim());
    expect(row(1)).toEqual(['1', 'Coinbase', '320', '-', '3.15000000\u00a0BTC']);
    expect(row(10)).toEqual(['10', 'Cat mint', '150', '10', '80\u00a0000\u00a0sats']);
    expect(row(11)).toEqual(['11', 'Inscription', '5\u00a0000', '8', '546\u00a0sats']);
  });

  it('plays from the first square to the last, then offers Play again', () => {
    const { click, wait, squares, current, root } = render();
    click('demo-play');
    expect(squares()).toBe(0);
    wait(1);
    expect([squares(), current()]).toEqual([1, '1']);
    wait(14);
    expect([squares(), current()]).toEqual([15, '15']);
    expect(root.querySelector('[data-testid="demo-play"]')).not.toBeNull();
    expect(runningIntervals(started, stopped)).toBe(0);
  });

  it('pauses where it is and plays on from there', () => {
    const { click, wait, squares } = render();
    click('demo-play');
    wait(4);
    click('demo-pause');
    wait(5);
    expect(squares()).toBe(4);
    click('demo-play');
    wait(1);
    expect(squares()).toBe(5);
  });

  it('goes square by square and starts over after the last', () => {
    const { click, squares, root } = render();
    click('demo-step');
    expect(squares()).toBe(1);
    click('demo-step');
    expect(squares()).toBe(2);
    expect(root.querySelector('[data-testid="demo-row-2"]')?.classList).toContain('current');
    expect(root.querySelector('[data-testid="demo-row-3"]')?.classList).toContain('waiting');
  });

  it('shows another layout complete, and stops playing', () => {
    const { click, wait, squares, root } = render();
    click('demo-play');
    wait(2);
    click('demo-fee');
    expect(squares()).toBe(15);
    wait(2);
    expect(squares()).toBe(15);
    expect(root.querySelector('[data-testid="demo-row-15"]')?.textContent).toContain('Paid the miner directly');
  });

  it('stops its timer when the page is left', () => {
    const { fixture, click } = render();
    click('demo-play');
    expect(runningIntervals(started, stopped)).toBe(1);
    fixture.destroy();
    expect(runningIntervals(started, stopped)).toBe(0);
  });
});
