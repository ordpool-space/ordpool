import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { SegmentedOption, SegmentedSwitchComponent } from '@components/_ordpool/segmented-switch/segmented-switch.component';
import { BlockArrangement } from './block-arrangement';
import { BlockArrangementService } from './block-arrangement.service';

/** The article that explains every arrangement. */
export const BLOCK_ARRANGEMENT_ARTICLE = '/block-arrangement';

/**
 * The reader's choice of how a block's transactions are laid out. One setting
 * for every block drawing, so it sits next to each one and changes all of
 * them at once. The "?" leads to the article on the three arrangements.
 */
@Component({
  selector: 'app-block-arrangement-switch',
  standalone: true,
  imports: [AsyncPipe, RouterLink, SegmentedSwitchComponent],
  template: `
    <span class="label" i18n="block-arrangement.label">Arrangement</span>
    <span class="choice">
      <app-segmented-switch [options]="options" [value]="service.arrangement$ | async" (valueChange)="service.set($event)"
        ariaLabel="Arrangement" i18n-ariaLabel="block-arrangement.label"></app-segmented-switch>
      <a class="explain" [routerLink]="articleUrl" title="How blocks are arranged" i18n-title="block-arrangement.explain"
        aria-label="How blocks are arranged" i18n-aria-label="block-arrangement.explain" data-testid="block-arrangement-explain">?</a>
    </span>
  `,
  styles: [`
    :host { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
    .choice { display: inline-flex; align-items: center; gap: 10px; }
    .label { color: rgba(255, 255, 255, 0.6); font-size: 13px; white-space: nowrap; }
    .explain {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      border: 1px solid var(--panel-border);
      color: rgba(255, 255, 255, 0.6);
      font-size: 12px;
      text-decoration: none;
      transition: color 120ms ease, border-color 120ms ease;
    }
    .explain:hover, .explain:focus-visible { color: var(--primary); border-color: var(--primary); }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockArrangementSwitchComponent {
  readonly service = inject(BlockArrangementService);
  readonly articleUrl = new RelativeUrlPipe(inject(StateService)).transform(BLOCK_ARRANGEMENT_ARTICLE);

  readonly options: SegmentedOption<BlockArrangement>[] = [
    { value: 'block', label: $localize`:@@block-arrangement.block:Block order`, testId: 'block-arrangement-block' },
    { value: 'fee', label: $localize`:@@block-arrangement.fee:Fee rate`, testId: 'block-arrangement-fee' },
    { value: 'bitmap', label: $localize`:@@block-arrangement.bitmap:Bitmap`, testId: 'block-arrangement-bitmap' },
  ];
}
