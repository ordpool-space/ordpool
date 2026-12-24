import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReadableStream } from 'stream/web';

import { base64, HTML, pendingBody, useNodeCrypto } from './ots-answers.fixture';
import { OtsCalendarPickerService } from './ots-calendar-picker.service';
import { OtsStampComponent } from './ots-stamp.component';
import { OtsLocalStamp, OtsStoreService } from './ots-store.service';

describe('OtsStampComponent stores a first answer only if it can be read', () => {
  useNodeCrypto();

  const g = globalThis as { fetch?: unknown };
  let previousFetch: unknown;
  let answers: Record<string, number[] | number>;
  const add = jest.fn<void, [OtsLocalStamp]>();

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    add.mockClear();
    previousFetch = g.fetch;
    // jsdom has no fetch; the only IO is the POST to our digest proxy
    g.fetch = jest.fn(async (url: string) => {
      const answer = answers[/\/ots\/digest\/(\w)$/.exec(url)![1]];
      return typeof answer === 'number'
        ? { ok: false, status: answer }
        : { ok: true, arrayBuffer: async () => new Uint8Array(answer).buffer };
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    g.fetch = previousFetch;
  });

  /** The one-letter URLs are the ones `pendingBody` names: 0x61 is "a". */
  async function stamp(): Promise<OtsStampComponent> {
    TestBed.configureTestingModule({
      providers: [
        OtsStampComponent,
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined } },
        { provide: OtsStoreService, useValue: { add, localStorageAvailable: true } },
        { provide: OtsCalendarPickerService, useValue: { pick: async () => [
          { nickname: 'alice', url: 'https://a' }, { nickname: 'bob', url: 'https://b' },
        ] } },
      ],
    });
    const component = TestBed.inject(OtsStampComponent);
    const bytes = new Uint8Array([1, 2, 3]);
    const file = {
      name: 'a.txt',
      slice: () => ({ arrayBuffer: async () => bytes.buffer }),
      stream: () => new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }),
    } as unknown as File;
    await (component as unknown as { handleFile(f: File): Promise<void> }).handleFile(file);
    return component;
  }

  it('one calendar sends a page: only the readable answer is stored, the other calendar shows an error', async () => {
    answers = { a: HTML, b: pendingBody(0x62) };
    const component = await stamp();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0].calendars.map((c) => [c.nickname, c.pendingBase64, c.lastResult, c.errorMessage])).toEqual([
      ['alice', '', 'error', 'the answer could not be read'],
      ['bob', base64(pendingBody(0x62)), 'error', 'failed to compute commitment'],
    ]);
    expect(component.status).toEqual({ kind: 'queued', filename: 'a.txt', calendars: ['bob'] });
  });

  it.each([
    ['no calendar sends a readable answer', { a: HTML, b: [] }, 'No calendar sent an answer that can be read. Please try again later.'],
    ['every calendar refuses', { a: 502, b: 502 }, 'All calendars rejected the submission. Check your network and try again.'],
  ])('%s: nothing is stored and the page says so', async (_name, sent, message) => {
    answers = sent;
    const component = await stamp();
    expect(add).not.toHaveBeenCalled();
    expect(component.status).toEqual({ kind: 'error', message });
  });
});
