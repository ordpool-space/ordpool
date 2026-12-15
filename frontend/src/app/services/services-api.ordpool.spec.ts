import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { NEVER, Subject } from 'rxjs';
import { ServicesApiServices } from './services-api.service';
import { defaultEnv } from './state.service';

/**
 * ordpool.space never calls mempool.space (HQ CLAUDE.md, "Never call
 * mempool.space from shipping code"). mempool's services backend (accounts,
 * accelerator, payments) is not ours and is not hosted for ordpool, so the
 * shipped default has no services API and the service sends nothing at
 * start, also for a visitor whose browser still holds a mempool `auth`.
 *
 * Built with the real defaults of StateService; HttpClient is replaced at the
 * service's IO boundary and records every request.
 */
describe('ServicesApiServices with the shipped defaults', () => {
  let http: HttpTestingController;

  function create(): ServicesApiServices {
    const state = { env: { ...defaultEnv }, isBrowser: true, networkChanged$: new Subject<string>(), servicesBackendInfo$: new Subject() };
    const storage = { getAuth: () => ({ token: 'a-mempool-session' }) };
    const router = { events: NEVER };
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    return new ServicesApiServices(TestBed.inject(HttpClient), state as any, storage as any, router as any);
  }

  beforeEach(() => localStorage.setItem('auth', JSON.stringify({ token: 'a-mempool-session' })));
  afterEach(() => localStorage.removeItem('auth'));

  it('names no mempool.space services API', () => {
    expect(defaultEnv.SERVICES_API ?? '').not.toMatch(/mempool\.space/);
  });

  it('sends no request at start, even with a mempool auth in the browser', () => {
    create();
    const sent = http.match(() => true).map((r) => r.request.urlWithParams);
    expect(sent).toEqual([]);
  });
});
