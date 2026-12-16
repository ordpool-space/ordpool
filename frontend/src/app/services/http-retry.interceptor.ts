import { HttpContext, HttpContextToken, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { retryWithBackoff } from '@app/shared/ordpool-backoff';

/** Attempts the interceptor adds to a failed GET, and its waits (about 1 s, then 2 s). */
export const HTTP_RETRY_ATTEMPTS = 2;
export const HTTP_RETRY_BASE_MS = 1_000;
export const HTTP_RETRY_MAX_MS = 4_000;

/**
 * Set on a request whose caller retries it itself. Without it, each of the
 * caller's attempts is sent up to three times by this interceptor, and the
 * two retry loops multiply.
 */
export const SKIP_HTTP_RETRY = new HttpContextToken<boolean>(() => false);

/** The context for a request whose caller handles failures and retries itself. */
export const ownRetry = (): HttpContext => new HttpContext().set(SKIP_HTTP_RETRY, true);

/**
 * Sends a failed GET again under the rule in shared/ordpool-backoff.ts: only a
 * network failure, 502 or 504, at most twice, with backoff. Everything else
 * (503, 501, any 4xx, every non-GET) reaches the caller at once; a broadcast is
 * never sent twice by this interceptor.
 */
@Injectable()
export class HttpRetryInterceptor implements HttpInterceptor {
  intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    if (req.method !== 'GET' || req.context.get(SKIP_HTTP_RETRY)) {
      return next.handle(req);
    }
    return next.handle(req).pipe(
      retryWithBackoff({ maxAttempts: HTTP_RETRY_ATTEMPTS, baseMs: HTTP_RETRY_BASE_MS, maxMs: HTTP_RETRY_MAX_MS }),
    );
  }
}
