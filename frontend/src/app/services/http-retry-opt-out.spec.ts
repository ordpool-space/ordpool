import { HTTP_INTERCEPTORS, HttpClient, HttpContext, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'fs';
import { join } from 'path';
import { NEVER, Observable, Subject } from 'rxjs';
import { ApiService } from './api.service';
import { ElectrsApiService } from './electrs-api.service';
import { HttpRetryInterceptor, ownRetry } from './http-retry.interceptor';
import { ServicesApiServices } from './services-api.service';
import { defaultEnv } from './state.service';

/**
 * A caller that retries an API call itself passes ownRetry(), so the
 * interceptor does not send each of its attempts up to three times.
 * These tests run the real ApiService and ServicesApiServices through the
 * real interceptor; HttpClient is answered at its IO boundary.
 */
describe('opting out of the interceptor retry', () => {
  let ctl: HttpTestingController;
  let api: ApiService;
  let services: ServicesApiServices;
  let electrs: ElectrsApiService;

  beforeEach(() => {
    jest.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: HTTP_INTERCEPTORS, useClass: HttpRetryInterceptor, multi: true },
      ],
    });
    ctl = TestBed.inject(HttpTestingController);
    const http = TestBed.inject(HttpClient);
    const state = { env: { ...defaultEnv, SERVICES_API: '/services' }, isBrowser: true, networkChanged$: new Subject<string>(), servicesBackendInfo$: new Subject() };
    api = new ApiService(http, state as any, {} as any, {} as any);
    electrs = new ElectrsApiService(http, state as any);
    services = new ServicesApiServices(http, state as any, { getAuth: () => null } as any, { events: NEVER } as any);
  });
  afterEach(() => { jest.useRealTimers(); ctl.verify(); });

  /** Answer every request with 504 until the interceptor gives up; return how many were sent. */
  function sentOn504(call$: Observable<unknown>): number {
    let failed = false;
    call$.subscribe({ error: () => { failed = true; } });
    let sent = 0;
    for (let i = 0; i < 10; i++) {
      for (const req of ctl.match(() => true)) { sent++; req.flush('x', { status: 504, statusText: 'x' }); }
      jest.advanceTimersByTime(10_000);
    }
    expect(failed).toBe(true);
    return sent;
  }

  const calls: Array<[string, (c?: HttpContext) => Observable<unknown>]> = [
    ['getBlocks$', (c) => api.getBlocks$(800_000, c)],
    ['getBlock$', (c) => api.getBlock$('h', c)],
    ['getTransactionTimes$', (c) => api.getTransactionTimes$(['t'], c)],
    ['getCpfpinfo$', (c) => api.getCpfpinfo$('t', c)],
    ['getBlockTxAudit$', (c) => api.getBlockTxAudit$('h', 't', c)],
    ['getHistoricalPoolsHashrate$', (c) => api.getHistoricalPoolsHashrate$('1y', c)],
    ['getPaymentStatus$', (c) => services.getPaymentStatus$('o', c)],
    ['getAddress$', (c) => electrs.getAddress$('a', c)],
    ['getScriptHashAddress$', (c) => electrs.getScriptHashAddress$('s', c)],
    ['getTransaction$', (c) => electrs.getTransaction$('t', c)],
  ];

  it.each(calls)('%s is sent once on 504 with ownRetry(), three times without', (_name, call) => {
    expect(sentOn504(call(ownRetry()))).toBe(1);
    expect(sentOn504(call())).toBe(3);
  });
});

/**
 * The call sites that retry by themselves. A component test per site would
 * have to build each upstream component; reading the source pins the one
 * argument that matters, and fails when a site drops it or its call changes.
 */
describe('callers with their own retry pass ownRetry()', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  const sites: Array<[string, RegExp]> = [
    ['components/blocks-list/blocks-list.component.ts', /getBlocks\$\([^;]*?, ownRetry\(\)\)/],
    ['components/transaction/transaction.component.ts', /getTransactionTimes\$\(\[txid\], ownRetry\(\)\)/],
    ['components/transaction/transaction.component.ts', /getCpfpinfo\$\(txId, ownRetry\(\)\)/],
    ['components/transaction/transaction.component.ts', /getBlock\$\(hash, ownRetry\(\)\)/],
    ['components/transaction/transaction.component.ts', /getBlockTxAudit\$\(hash, txid, ownRetry\(\)\)/],
    ['components/tracker/tracker.component.ts', /getCpfpinfo\$\(txId, ownRetry\(\)\)/],
    ['components/hashrates-chart-pools/hashrate-chart-pools.component.ts', /getHistoricalPoolsHashrate\$\(timespan, ownRetry\(\)\)/],
    ['components/bitcoin-invoice/bitcoin-invoice.component.ts', /getPaymentStatus\$\(this\.invoice\.btcpayInvoiceId, ownRetry\(\)\)/],
    ['components/address/address.component.ts', /getAddress\$\(this\.addressString, ownRetry\(\)\)/],
    ['components/address/address.component.ts', /getScriptHashAddress\$\(this\.addressString, ownRetry\(\)\)/],
    ['components/address/address.component.ts', /getTransaction\$\(row\.txid, ownRetry\(\)\)/],
    ['components/address/address.component.ts', /getPubKeyAddress\$\(this\.addressString, ownRetry\(\)\)/],
  ];

  it.each(sites)('%s: %s', (file, call) => {
    expect(src(file)).toMatch(call);
  });
});
