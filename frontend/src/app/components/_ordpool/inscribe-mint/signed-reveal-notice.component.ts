import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';

/**
 * On every page: looks after unfinished inscribes and mints when the app loads, and
 * says so when a reveal could not be sent or exists only in this page. /inscribe
 * itself shows the boxes with the buttons instead.
 */
@Component({
  selector: 'app-signed-reveal-notice',
  template: `
    <div class="signed-reveal-notice" role="alert" *ngIf="history.stranded().length && !onInscribe()" data-testid="signed-reveal-notice">
      The second transaction of your inscription is signed but not sent yet.
      <a [routerLink]="['/inscribe' | relativeUrl]" data-testid="signed-reveal-notice-link">Send it again</a>
    </div>
    <div class="signed-reveal-notice" role="alert" *ngIf="history.onlyHere().length && !onInscribe()" data-testid="unsaved-reveal-notice">
      The second transaction of your inscription is only on this page. Copy it before you close it.
      <a [routerLink]="['/inscribe' | relativeUrl]" data-testid="unsaved-reveal-notice-link">Copy it</a>
    </div>`,
  styles: [`
    .signed-reveal-notice { margin: 0.5rem; padding: 0.75rem; text-align: center; background: rgba(255, 193, 7, 0.12); border: 1px solid rgba(255, 193, 7, 0.35); color: #ffe08a; }
    a { color: #ffd34d; text-decoration: underline; }
  `],
  changeDetection: ChangeDetectionStrategy.Default,
  standalone: false,
})
export class SignedRevealNoticeComponent implements OnInit {
  readonly history = inject(WalletHistoryService);
  private router = inject(Router);

  onInscribe(): boolean {
    return /\/inscribe(?:[?#]|$)/.test(this.router.url);
  }

  ngOnInit(): void {
    this.history.start().catch((err: unknown) => console.error('[inscribe] unfinished inscriptions could not be checked:', err));
  }
}
