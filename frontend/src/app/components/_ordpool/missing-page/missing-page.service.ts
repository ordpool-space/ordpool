import { Location } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { NavigationError, NavigationStart, Router } from '@angular/router';
import { isMissingChunk } from '@app/shared/ordpool-chunk-retry';

/**
 * The address of a page whose files did not arrive, after every repeat of
 * `withChunkRetry`. The first navigation is over before the root component
 * exists, so this service is started by an app initializer.
 */
@Injectable({ providedIn: 'root' })
export class MissingPageService {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly missing = signal<string | null>(null);
  readonly url = this.missing.asReadonly();
  private readonly pageBelow = signal(false);
  /** Whether a page is shown under the notice, so there is something to go on with. */
  readonly hasPageBelow = this.pageBelow.asReadonly();

  constructor() {
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.missing.set(null);
      } else if (event instanceof NavigationError && isMissingChunk(event.error)) {
        this.missing.set(event.url);
        this.pageBelow.set(this.router.navigated);
        // The router puts the address of the page before back. On the first
        // navigation there is none and it writes "/", so a reload would open
        // the start page.
        if (!this.router.navigated) {
          this.location.replaceState(event.url);
        }
      }
    });
  }

  close(): void {
    this.missing.set(null);
  }

  /**
   * Opens the page with a full load, not with the router: a tab that was open
   * during a deploy knows only file names that are gone for good, and the new
   * index.html brings the new ones. A reload works for an address with a
   * fragment too, where assigning the same address loads nothing.
   */
  tryAgain(): void {
    const url = this.missing();
    if (url === null) {
      return;
    }
    if (this.location.path(true) !== url) {
      this.location.go(url);
    }
    window.location.reload();
  }
}
