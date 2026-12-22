import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ReplaySubject } from 'rxjs';

import { StateService } from '../state.service';
import { BitmapApiService, BitmapResponse, BitmapResult } from './bitmap-api.service';

/**
 * The bitmap data service, against a mocked HTTP boundary.
 *
 * The server answers 200 null for a block past its own tip and 503 when it
 * cannot answer. The service leans on the chain tip it knows: a height
 * beyond it, or a null while no tip is known, has not been mined; a null for
 * a block our tip includes, like a 503, is our server not answering. Those
 * two get retried, and if they keep failing it is reported as a failure and
 * not kept. Network failures, 502 and 504 are the HTTP retry interceptor's
 * job, so the service does not ask again on top of it.
 */
describe('BitmapApiService', () => {
  const url = (h: number) => `/api/v1/ordpool/bitmap/${h}`;
  const block: BitmapResponse = { height: 800_000, hash: 'abc', sizes: [1, 2, 3] };

  let service: BitmapApiService;
  let http: HttpTestingController;
  let state: { latestBlockHeight: number; chainTip$: ReplaySubject<number> };

  beforeEach(() => {
    jest.useFakeTimers();
    state = { latestBlockHeight: 900_000, chainTip$: new ReplaySubject<number>(1) };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: StateService, useValue: state },
      ],
    });
    service = TestBed.inject(BitmapApiService);
    http = TestBed.inject(HttpTestingController);
  });

  let errors: jest.SpyInstance;
  beforeEach(() => {
    // The service reports a failed load to the console on purpose: a
    // failure is shown to the reader AND logged, never swallowed. The spy
    // keeps the run's output clean and lets the failure tests pin that.
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    http.verify();
    errors.mockRestore();
    jest.useRealTimers();
  });

  const collect = (height: number) => {
    const out: BitmapResult[] = [];
    service.getBitmap(height).subscribe((r) => out.push(r));
    return out;
  };

  /** Let the backoff before retry number `n` (1-based) elapse. */
  const waitForRetry = (n: number) =>
    jest.advanceTimersByTime(BitmapApiService.retryBaseMs * 2 ** (n - 1));

  it('reports a block past the chain tip as not mined, without asking', () => {
    const out = collect(900_001);

    http.expectNone(url(900_001));
    expect(out).toEqual([{ kind: 'not-mined' }]);
  });

  it('asks when the tip is not known yet', () => {
    state.latestBlockHeight = -1;
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush(block);
    expect(out).toEqual([{ kind: 'ready', data: block }]);
  });

  it('keeps an answer for the session', () => {
    const first = collect(800_000);
    http.expectOne(url(800_000)).flush(block);
    const second = collect(800_000);

    http.expectNone(url(800_000));
    expect(first).toEqual([{ kind: 'ready', data: block }]);
    expect(second).toEqual([{ kind: 'ready', data: block }]);
  });

  it('retries a null answer for a mined block and shows what the retry brings', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush(null);
    expect(out).toEqual([]);
    waitForRetry(1);
    http.expectOne(url(800_000)).flush(block);

    expect(out).toEqual([{ kind: 'ready', data: block }]);
  });

  it('reports a failure once the retries are spent, and does not keep it', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush(null);
    for (let n = 1; n <= BitmapApiService.retries; n++) {
      waitForRetry(n);
      http.expectOne(url(800_000)).flush(null);
    }
    expect(out).toEqual([{ kind: 'failed' }]);
    expect(errors).toHaveBeenCalledWith('bitmap data for block 800000 could not be loaded', expect.any(Error));

    // A later viewer, or the reader's own retry, asks again.
    const again = collect(800_000);
    http.expectOne(url(800_000)).flush(block);
    expect(again).toEqual([{ kind: 'ready', data: block }]);
  });

  it('retries a 503 like a null answer', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush('busy', { status: 503, statusText: 'Service Unavailable' });
    for (let n = 1; n <= BitmapApiService.retries; n++) {
      waitForRetry(n);
      http.expectOne(url(800_000)).flush('busy', { status: 503, statusText: 'Service Unavailable' });
    }

    expect(out).toEqual([{ kind: 'failed' }]);
  });

  it('does not ask again after a 502 or a network failure: the HTTP retry interceptor already did', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush('boom', { status: 502, statusText: 'Bad Gateway' });
    jest.advanceTimersByTime(BitmapApiService.retryBaseMs * 2 ** BitmapApiService.retries);
    http.expectNone(url(800_000));

    expect(out).toEqual([{ kind: 'failed' }]);
  });

  it('does not ask again after a 400: the same request gets the same answer', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush('bad', { status: 400, statusText: 'Bad Request' });
    jest.advanceTimersByTime(BitmapApiService.retryBaseMs * 2 ** BitmapApiService.retries);
    http.expectNone(url(800_000));

    expect(out).toEqual([{ kind: 'failed' }]);
  });

  it('reads a null as not mined while no chain tip is known, without retrying', () => {
    state.latestBlockHeight = -1;
    const out = collect(999_999);

    http.expectOne(url(999_999)).flush(null);
    jest.advanceTimersByTime(BitmapApiService.retryBaseMs * 2 ** BitmapApiService.retries);
    http.expectNone(url(999_999));

    expect(out).toEqual([{ kind: 'not-mined' }]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('loads a not-mined block once the chain tip reaches it', () => {
    const out = collect(900_001);
    http.expectNone(url(900_001));
    expect(out).toEqual([{ kind: 'not-mined' }]);

    state.chainTip$.next(900_000);
    http.expectNone(url(900_001));

    state.latestBlockHeight = 900_001;
    state.chainTip$.next(900_001);
    const fresh = { ...block, height: 900_001 };
    http.expectOne(url(900_001)).flush(fresh);

    expect(out).toEqual([{ kind: 'not-mined' }, { kind: 'ready', data: fresh }]);
  });

  it('does not keep a block a reorg can still replace', () => {
    const recent = 900_000 - BitmapApiService.settledDepth + 1;
    collect(recent);
    http.expectOne(url(recent)).flush({ ...block, height: recent });

    collect(recent);
    http.expectOne(url(recent)).flush({ ...block, height: recent });
  });

  it('keeps a block exactly at the settled depth', () => {
    const settled = 900_000 - BitmapApiService.settledDepth;
    collect(settled);
    http.expectOne(url(settled)).flush({ ...block, height: settled });

    collect(settled);
    http.expectNone(url(settled));
  });

  it('treats an empty transaction list as a non-answer: every block has its coinbase', () => {
    const out = collect(800_000);

    http.expectOne(url(800_000)).flush({ ...block, sizes: [] });
    for (let n = 1; n <= BitmapApiService.retries; n++) {
      waitForRetry(n);
      http.expectOne(url(800_000)).flush({ ...block, sizes: [] });
    }

    expect(out).toEqual([{ kind: 'failed' }]);
  });
});
