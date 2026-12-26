import { ComponentFixture, TestBed } from '@angular/core/testing';
import * as workers from '@app/components/_ordpool/digital-artifact-viewer/code-viewer/create-highlight-worker';

import { ColouredCodeComponent, HIGHLIGHT_TIME_MS } from './coloured-code.component';
import { highlight, HighlightLanguage, MAX_COLOURED_PIECES } from './highlight';

/** A worker the test answers for. */
class Hand {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  asked: unknown[] = [];
  ended = false;
  postMessage(request: unknown): void { this.asked.push(request); }
  terminate(): void { this.ended = true; }
}

describe('coloured code', () => {
  let hands: Hand[];
  beforeEach(() => {
    jest.useFakeTimers();
    hands = [];
    (globalThis as { Worker?: unknown }).Worker = Hand;
    jest.spyOn(workers, 'createHighlightWorker').mockImplementation(() => { const h = new Hand(); hands.push(h); return h as unknown as Worker; });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete (globalThis as { Worker?: unknown }).Worker;
    TestBed.resetTestingModule();
  });

  function show(text: string, language: HighlightLanguage | null): { fixture: ComponentFixture<ColouredCodeComponent>; code: () => HTMLElement; set: (text: string) => void } {
    const fixture = TestBed.createComponent(ColouredCodeComponent);
    fixture.componentRef.setInput('text', text);
    fixture.componentRef.setInput('language', language);
    fixture.detectChanges();
    return { fixture, code: () => { fixture.detectChanges(); return fixture.nativeElement.querySelector('code'); }, set: (t) => { fixture.componentRef.setInput('text', t); fixture.detectChanges(); } };
  }

  it('shows the text plain at once and coloured when the worker answers, which then ends', () => {
    const { code } = show('let a=1;', 'javascript');
    expect([code().textContent, code().children.length]).toEqual(['let a=1;', 0]);
    expect(hands[0].asked).toEqual([{ text: 'let a=1;', language: 'javascript' }]);
    hands[0].onmessage!({ data: '<span class="hljs-keyword">let</span> a=1;' });
    expect(code().querySelector('.hljs-keyword')?.textContent).toBe('let');
    expect(hands[0].ended).toBe(true);
  });

  it('ends a worker that takes too long, and the text stays plain and complete', () => {
    const { code } = show('aaaa', 'yaml');
    jest.advanceTimersByTime(HIGHLIGHT_TIME_MS - 1);
    expect(hands[0].ended).toBe(false);
    jest.advanceTimersByTime(1);
    expect(hands[0].ended).toBe(true);
    expect([code().textContent, code().children.length]).toEqual(['aaaa', 0]);
  });

  it('another text ends the work on the one before and is shown plain first', () => {
    const { code, set } = show('one', 'css');
    hands[0].onmessage!({ data: '<span>one</span>' });
    set('two');
    expect([code().textContent, code().children.length]).toEqual(['two', 0]);
    set('three');
    expect(hands.map((h) => h.ended)).toEqual([true, true, false]);
  });

  it('ends the work when the text leaves the page', () => {
    show('one', 'css').fixture.destroy();
    expect(hands[0].ended).toBe(true);
  });

  it('keeps the text plain when the worker answers null, or fails and is reported', () => {
    const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = show('1', 'json');
    hands[0].onmessage!({ data: null });
    expect(first.code().textContent).toBe('1');
    expect(report).not.toHaveBeenCalled();
    const second = show('2', 'json');
    hands[1].onerror!({ message: 'no file' });
    expect([second.code().textContent, hands[1].ended]).toEqual(['2', true]);
    expect(report).toHaveBeenLastCalledWith(expect.any(String), 'no file');
    // A file that is not there comes as an event without a message.
    show('3', 'json');
    hands[2].onerror!({} as { message: string });
    expect(report).toHaveBeenLastCalledWith(expect.any(String), 'the worker did not load');
  });

  it('keeps the text plain and reports it when the browser allows no worker', () => {
    const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.mocked(workers.createHighlightWorker).mockImplementation(() => { throw new Error('forbidden'); });
    const { code } = show('let a=1;', 'javascript');
    expect([code().textContent, code().children.length]).toEqual(['let a=1;', 0]);
    expect(report).toHaveBeenCalledWith(expect.any(String), 'forbidden');
  });

  it('asks no worker for text without a language', () => {
    expect(show('plain', null).code().classList).not.toContain('hljs');
    expect(hands).toEqual([]);
  });
});

describe('highlight', () => {
  it('escapes the text it colours', () => {
    expect(highlight({ text: '"<img src=x onerror=1>"', language: 'json' })).toBe('<span class="hljs-string">&quot;&lt;img src=x onerror=1&gt;&quot;</span>');
  });

  it('answers null for more pieces than the page can lay out', () => {
    expect(highlight({ text: '1 '.repeat(MAX_COLOURED_PIECES), language: 'json' })).not.toBeNull();
    expect(highlight({ text: '1 '.repeat(MAX_COLOURED_PIECES + 1), language: 'json' })).toBeNull();
  });
});
