import { HTTP_INTERCEPTORS, HttpErrorResponse, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DigitalArtifact, DigitalArtifactType } from 'ordpool-parser';
import { WalletService } from 'ordpool-sdk';
import { of } from 'rxjs';
import { HttpRetryInterceptor } from '../http-retry.interceptor';
import { StateService } from '../state.service';
import { DigitalArtifactsFetcherService } from './digital-artifacts-fetcher.service';

/**
 * The transaction behind a preview comes from our own backend and from nowhere
 * else: a visitor's interest in a transaction reaches no third party, and a
 * failure is told as a failure.
 */

/** Mainnet transaction with one HTML inscription, captured from api.ordpool.space on 2026-12-28. */
const TX = JSON.parse(readFileSync(join(__dirname, '../../components/_ordpool/cube-world/fixtures/tx-html-inscription.json'), 'utf8'));
const OUR_URL = `/api/tx/${TX.txid}`;

function setUp() {
  TestBed.configureTestingModule({ providers: [
    provideHttpClient(withInterceptorsFromDi()),
    provideHttpClientTesting(),
    // The app's own interceptor, so what counts is every request that leaves the page.
    { provide: HTTP_INTERCEPTORS, useClass: HttpRetryInterceptor, multi: true },
    { provide: StateService, useValue: { isBrowser: true, env: { ROOT_NETWORK: '' }, networkChanged$: of('') } },
    { provide: WalletService, useValue: { isMainnet$: of(true) } },
  ] });
  const http = TestBed.inject(HttpTestingController);
  const service = TestBed.inject(DigitalArtifactsFetcherService);
  const seen: { artifacts?: DigitalArtifact[]; error?: unknown } = {};
  const fetch = () => service.fetchArtifacts(TX.txid).subscribe({ next: (a) => { seen.artifacts = a; }, error: (e) => { seen.error = e; } });
  /** Every request waiting for an answer, whatever host it goes to. */
  const waiting = () => http.match(() => true);
  return { fetch, seen, waiting };
}

describe('DigitalArtifactsFetcherService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    [404, 'Not Found'],
    [500, 'Internal Server Error'],
    [503, 'Service Unavailable'],
  ])('answers our backend with %i, that very error arrives and nobody else is asked', (status, statusText) => {
    const { fetch, seen, waiting } = setUp();
    fetch();
    const [ours, ...others] = waiting();
    expect(ours.request.url).toBe(OUR_URL);
    expect(others).toEqual([]);
    ours.flush('no', { status, statusText });
    jest.advanceTimersByTime(60_000);
    expect(waiting()).toEqual([]);
    expect(seen.artifacts).toBeUndefined();
    expect(seen.error).toBeInstanceOf(HttpErrorResponse);
    expect(seen.error).toMatchObject({ status, url: OUR_URL, error: 'no' });
  });

  it('does our backend not answer at all, only our backend is asked again, and then the error arrives', () => {
    const { fetch, seen, waiting } = setUp();
    fetch();
    const asked: string[] = [];
    for (let open = waiting(); open.length > 0; open = waiting()) {
      for (const request of open) {
        asked.push(request.request.url);
        request.error(new ProgressEvent('error'));
      }
      jest.advanceTimersByTime(60_000);
    }
    expect(asked).toEqual([OUR_URL, OUR_URL, OUR_URL]);
    expect(seen.error).toMatchObject({ status: 0, url: OUR_URL });
  });

  it('a failure is not remembered: the next look asks our backend again and shows what is there', () => {
    const { fetch, seen, waiting } = setUp();
    fetch();
    waiting()[0].flush('no', { status: 500, statusText: 'Internal Server Error' });
    fetch();
    const again = waiting();
    expect(again.map((r) => r.request.url)).toEqual([OUR_URL]);
    again[0].flush(TX);
    expect(seen.artifacts?.map((a) => [a.type, a.transactionId])).toEqual([[DigitalArtifactType.Inscription, TX.txid]]);
    // What was found is remembered.
    fetch();
    expect(waiting()).toEqual([]);
  });
});
