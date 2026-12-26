import { TestBed } from '@angular/core/testing';
import { OrdpoolMomentComponent } from './moment.component';

const NBSP = '\u00a0';

describe('OrdpoolMomentComponent', () => {
  beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 11, 23, 20, 0) }); });
  afterEach(() => { jest.useRealTimers(); });

  function render(at: unknown) {
    const fixture = TestBed.createComponent(OrdpoolMomentComponent);
    fixture.componentRef.setInput('at', at);
    fixture.detectChanges();
    const span = fixture.nativeElement.querySelector('span') as HTMLElement;
    return { fixture, shown: () => [span.textContent, span.title] };
  }

  it('says today for a moment on the current day, and the date from midnight on', () => {
    const { shown } = render(new Date(2026, 11, 23, 14, 32));
    const date = `2026-12-23${NBSP}14:32`;
    expect(shown()).toEqual([`today${NBSP}14:32`, date]);
    jest.advanceTimersByTime(4 * 3600 * 1000 - 1);
    expect(shown()).toEqual([`today${NBSP}14:32`, date]);
    jest.advanceTimersByTime(1);
    expect(shown()).toEqual([date, date]);
  });

  it.each([['a date', new Date(2026, 10, 4, 9, 5)], ['ISO text', new Date(2026, 10, 4, 9, 5).toISOString()], ['milliseconds', new Date(2026, 10, 4, 9, 5).getTime()]])('writes the date of another day, from %s', (_, at) => {
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const { shown } = render(at);
    const waits = timers.mock.calls.filter(([, ms]) => (ms ?? 0) > 60_000);
    timers.mockRestore();
    expect(shown()).toEqual([`2026-11-04${NBSP}09:05`, `2026-11-04${NBSP}09:05`]);
    expect(waits).toEqual([]);
  });

  it.each([null, undefined, 'no date', NaN])('shows nothing for %p', (at) => {
    expect(render(at).shown()).toEqual(['', '']);
  });

  it('does nothing at midnight once it is gone', () => {
    const { fixture } = render(new Date(2026, 11, 23, 14, 32));
    const waiting = jest.getTimerCount();
    fixture.destroy();
    expect(jest.getTimerCount()).toBe(waiting - 1);
  });
});
