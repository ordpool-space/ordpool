import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MissingPageService } from './missing-page.service';

/** Says that a page did not load, over whatever is shown: an empty site on the first visit, the page before on a later click. */
@Component({
  selector: 'app-missing-page',
  template: `
    @if (missingPage.url() !== null) {
      <div class="missing-page" role="alert" data-testid="missing-page">
        @if (missingPage.hasPageBelow()) {
          <button type="button" class="btn-close btn-close-white" aria-label="Close" data-testid="missing-page-close" (click)="missingPage.close()"></button>
        }
        <h5 class="mb-2">Could not load this page.</h5>
        <button type="button" class="btn btn-outline-info btn-sm" data-testid="missing-page-retry" (click)="missingPage.tryAgain()">Try again</button>
      </div>
    }
  `,
  styles: [`
    .missing-page {
      position: fixed;
      top: 90px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 99;
      width: max-content;
      max-width: calc(100vw - 30px);
      padding: 1rem 3rem;
      text-align: center;
      background: var(--panel-bg);
      border: 1px solid var(--panel-border);
    }
    .btn-close {
      position: absolute;
      top: 0.75rem;
      right: 0.75rem;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MissingPageComponent {
  protected readonly missingPage = inject(MissingPageService);
}
