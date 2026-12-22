import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptorsFromDi, HTTP_INTERCEPTORS } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { defer, of, throwError } from 'rxjs';
import { HttpRetryInterceptor, ownRetry } from '../services/http-retry.interceptor';
import { backoffDelayMs, backoffTicks, isRetryable, repeatWithBackoff, retryWithBackoff } from './ordpool-backoff';

const err = (status: number) => new HttpErrorResponse({ status, statusText: 'x', url: '/x' });

describe('the retry rule', () => {
  test('only a network failure, 502 and 504 are asked again', () => {
    const asked = [0, 400, 404, 410, 422, 429, 500, 501, 502, 503, 504].filter((s) => isRetryable(err(s)));
    expect(asked).toEqual([0, 502, 504]);
    expect(isRetryable(new Error('x'))).toBe(false);
  });

  test('waits double up to the cap, half fixed and half random', () => {
    expect([0, 1, 2, 3, 4].map((a) => backoffDelayMs(a, 1_000, 4_000, () => 0))).toEqual([500, 1_000, 2_000, 2_000, 2_000]);
    expect([0, 1, 2, 3, 4].map((a) => backoffDelayMs(a, 1_000, 4_000, () => 1))).toEqual([1_000, 2_000, 4_000, 4_000, 4_000]);
  });
});

describe('the operators (fake clock)', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.spyOn(Math, 'random').mockReturnValue(1); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  function run<T>(source$: import('rxjs').Observable<T>) {
    const out: { values: T[], error?: unknown, done: boolean } = { values: [], done: false };
    source$.subscribe({ next: (v) => out.values.push(v), error: (e) => { out.error = e; }, complete: () => { out.done = true; } });
    return out;
  }

  test('retryWithBackoff sends a retryable failure again, at most maxAttempts times, with growing waits', () => {
    let sent = 0;
    const r = run(defer(() => { sent++; return throwError(() => err(504)); }).pipe(retryWithBackoff({ maxAttempts: 3, baseMs: 1_000, maxMs: 10_000 })));
    expect(sent).toBe(1);
    jest.advanceTimersByTime(999);
    expect(sent).toBe(1);
    jest.advanceTimersByTime(1);
    expect(sent).toBe(2);
    jest.advanceTimersByTime(2_000);
    expect(sent).toBe(3);
    jest.advanceTimersByTime(4_000);
    expect(sent).toBe(4);
    jest.advanceTimersByTime(60_000);
    expect([sent, (r.error as HttpErrorResponse).status]).toEqual([4, 504]);
  });

  test('a 503, a 4xx or a giveUp ends at once', () => {
    for (const status of [503, 404, 501]) {
      let sent = 0;
      const r = run(defer(() => { sent++; return throwError(() => err(status)); }).pipe(retryWithBackoff({ maxAttempts: 5, baseMs: 1_000, maxMs: 1_000 })));
      jest.advanceTimersByTime(60_000);
      expect([status, sent, (r.error as HttpErrorResponse).status]).toEqual([status, 1, status]);
    }
    let sent = 0;
    run(defer(() => { sent++; return throwError(() => err(502)); }).pipe(retryWithBackoff({ maxAttempts: 5, baseMs: 1_000, maxMs: 1_000, giveUp: () => true })));
    jest.advanceTimersByTime(60_000);
    expect(sent).toBe(1);
  });

  test('repeatWithBackoff polls at most maxAttempts times in all', () => {
    let polls = 0;
    const r = run(defer(() => { polls++; return of(polls); }).pipe(repeatWithBackoff({ maxAttempts: 4, baseMs: 1_000, maxMs: 2_000 })));
    jest.advanceTimersByTime(3_600_000);
    expect([polls, r.values, r.done]).toEqual([4, [1, 2, 3, 4], true]);
  });

  test('backoffTicks: maxAttempts ticks, waits growing to the cap', () => {
    const r = run(backoffTicks({ maxAttempts: 4, baseMs: 15_000, maxMs: 60_000 }));
    jest.advanceTimersByTime(14_999);
    expect(r.values).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(r.values).toEqual([0]);
    jest.advanceTimersByTime(30_000);
    expect(r.values).toEqual([0, 1]);
    jest.advanceTimersByTime(60_000 + 60_000);
    expect([r.values, r.done]).toEqual([[0, 1, 2, 3], true]);
  });
});

describe('HttpRetryInterceptor', () => {
  let http: HttpClient;
  let ctl: HttpTestingController;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(1);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: HTTP_INTERCEPTORS, useClass: HttpRetryInterceptor, multi: true },
      ],
    });
    http = TestBed.inject(HttpClient);
    ctl = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  /** Answer every request to `url` with `status`, counting them, until the clock has run out. */
  function answerAll(url: string, status: number): number {
    let n = 0;
    for (let i = 0; i < 10; i++) {
      for (const req of ctl.match(url)) { n++; req.flush('x', { status, statusText: 'x' }); }
      jest.advanceTimersByTime(10_000);
    }
    return n;
  }

  test('a GET with 504 is sent three times in all, then the error reaches the caller', () => {
    let error: HttpErrorResponse | undefined;
    http.get('/a').subscribe({ error: (e) => { error = e; } });
    expect(answerAll('/a', 504)).toBe(3);
    expect(error?.status).toBe(504);
  });

  test('a GET with 503 or 404 is sent once', () => {
    for (const status of [503, 404]) {
      let error: HttpErrorResponse | undefined;
      http.get('/b').subscribe({ error: (e) => { error = e; } });
      expect([status, answerAll('/b', status), error?.status]).toEqual([status, 1, status]);
    }
  });

  test('a GET whose caller retries itself is sent once, even on 504', () => {
    let error: HttpErrorResponse | undefined;
    http.get('/own', { context: ownRetry() }).subscribe({ error: (e) => { error = e; } });
    expect([answerAll('/own', 504), error?.status]).toEqual([1, 504]);
  });

  test('a POST is never sent twice, even on 502', () => {
    let error: HttpErrorResponse | undefined;
    http.post('/tx', 'hex').subscribe({ error: (e) => { error = e; } });
    expect([answerAll('/tx', 502), error?.status]).toEqual([1, 502]);
  });

  test('a GET that fails once with a network error and then answers succeeds', () => {
    let value: unknown;
    http.get('/c').subscribe((v) => { value = v; });
    ctl.expectOne('/c').error(new ProgressEvent('error'));
    jest.advanceTimersByTime(1_000);
    ctl.expectOne('/c').flush({ ok: true });
    expect(value).toEqual({ ok: true });
  });
});
