import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { calendarResultFromProxy, NOT_FOUND_GRACE_MS } from './ots-poller.service';
import { OtsPendingQueueComponent } from './ots-pending-queue.component';
import { OtsLocalStamp, OtsStoreService } from './ots-store.service';

// Mapping OTSAPI-01 / X-14: a calendar answers 404 "Not found" for a
// commitment it does not hold (opentimestamps-server rpc.py:172-188), and our
// upgrade proxy reports it as {"status":"not-found"}.
describe('calendarResultFromProxy', () => {
  const submittedAt = 1_000_000;

  it('pending stays pending', () => {
    expect(calendarResultFromProxy('pending', submittedAt, submittedAt + NOT_FOUND_GRACE_MS * 10)).toBe('pending');
  });

  it('"not-found" right after submitting is the journal lag, still pending', () => {
    expect(calendarResultFromProxy('not-found', submittedAt, submittedAt + NOT_FOUND_GRACE_MS - 1)).toBe('pending');
  });

  it('OTSAPI-01b: "not-found" after the grace period is reported as not found', () => {
    expect(calendarResultFromProxy('not-found', submittedAt, submittedAt + NOT_FOUND_GRACE_MS)).toBe('not-found');
  });
});

describe('OtsPendingQueueComponent shows a calendar that does not hold the stamp', () => {
  it('says "not found at this calendar", not "still pending"', () => {
    const stamp = {
      id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', submittedAt: 0, status: 'queued', readyAt: null,
      calendars: [{
        nickname: 'alice', uri: 'https://alice.btc.calendar.opentimestamps.org', pendingBase64: '', commitmentHex: 'ab',
        upgradedBase64: null, lastCheckedAt: 1, lastResult: 'not-found', errorMessage: null,
      }],
    } as unknown as OtsLocalStamp;
    TestBed.configureTestingModule({
      declarations: [OtsPendingQueueComponent],
      providers: [{ provide: OtsStoreService, useValue: { stamps$: () => of([stamp]) } }],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(OtsPendingQueueComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="ots-calendar-not-found"]')?.textContent?.trim()).toBe('not found at this calendar');
    expect(root.textContent).not.toContain('still pending');
  });
});

describe('OtsPollerService reads the proxy\'s not-found answer', () => {
  it('records "not-found" for a calendar that does not hold a stamp past the grace period', async () => {
    // Imported here so the service's constructor timer starts only in this test.
    const { OtsPollerService } = await import('./ots-poller.service');
    const stamp = {
      id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', submittedAt: Date.now() - NOT_FOUND_GRACE_MS, status: 'queued', readyAt: null,
      calendars: [{
        nickname: 'alice', uri: 'https://alice.btc.calendar.opentimestamps.org', pendingBase64: '', commitmentHex: 'ab',
        upgradedBase64: null, lastCheckedAt: 0, lastResult: 'pending', errorMessage: null,
      }],
    } as unknown as OtsLocalStamp;
    let stored = stamp;
    const store = {
      snapshot: () => [] as OtsLocalStamp[],
      update: (_id: string, fn: (s: OtsLocalStamp) => OtsLocalStamp) => { stored = fn(stored); },
    } as unknown as OtsStoreService;
    // jsdom has no fetch; the poller's only IO is this call to our proxy
    const g = globalThis as { fetch?: unknown };
    const previousFetch = g.fetch;
    g.fetch = jest.fn().mockResolvedValue({
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ status: 'not-found' }),
    });
    const poller = new OtsPollerService(store);
    try {
      await (poller as unknown as { upgradeOne(s: OtsLocalStamp, uri: string): Promise<void> }).upgradeOne(stamp, stamp.calendars[0].uri);
      expect(stored.calendars[0].lastResult).toBe('not-found');
    } finally {
      poller.ngOnDestroy();
      g.fetch = previousFetch;
    }
  });
});
