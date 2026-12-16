import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { BlockLayoutKind, isBlockLayoutKind } from './block-layout';
import { BlockLayoutService } from './block-layout.service';

/** The article that explains every layout. */
export const BLOCK_LAYOUT_ARTICLE = '/block-layout';

/** Each list on a page (the audit shows two drawings) has its own id for its label. */
let nextListId = 0;

/**
 * The reader's choice of how a block's transactions are laid out (the
 * layout). One setting for every block drawing, so it sits next to each
 * one and changes all of them at once. A plain list keeps the row above the
 * drawing quiet; the "?" leads to the article on the three layouts.
 */
@Component({
  selector: 'app-block-layout-switch',
  standalone: true,
  imports: [AsyncPipe, RouterLink],
  template: `
    @let current = service.layout$ | async;
    <label class="label" [for]="listId" i18n="block-layout.label">Layout</label>
    <span class="select-wrap">
      <select [id]="listId" class="select" (change)="choose($event)" data-testid="block-layout-select">
        @for (option of options; track option.value) {
          <option [value]="option.value" [selected]="option.value === current">{{ option.label }}</option>
        }
      </select>
    </span>
    <a class="explain" [routerLink]="articleUrl" title="How blocks are laid out" i18n-title="block-layout.explain"
      aria-label="How blocks are laid out" i18n-aria-label="block-layout.explain" data-testid="block-layout-explain">?</a>
  `,
  styles: [`
    :host { display: inline-flex; align-items: center; gap: 10px; }
    .label { color: rgba(255, 255, 255, 0.6); font-size: 13px; margin: 0; white-space: nowrap; }
    .select-wrap { position: relative; display: inline-flex; }
    /* A quiet native list: thin frame, no fill, a small chevron of our own. */
    .select {
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
      border: 1px solid var(--panel-border);
      border-radius: 0;
      color: #fff;
      font-size: 13px;
      line-height: 1;
      padding: 7px 30px 7px 11px;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;
    }
    .select:hover { background: var(--panel-hover); }
    .select:focus-visible { outline: 1px solid var(--primary); outline-offset: -1px; }
    .select option { background: var(--panel-bg); color: #fff; }
    .select-wrap::after {
      content: '';
      position: absolute;
      right: 12px;
      top: 50%;
      width: 6px;
      height: 6px;
      margin-top: -5px;
      border-right: 1px solid rgba(255, 255, 255, 0.6);
      border-bottom: 1px solid rgba(255, 255, 255, 0.6);
      transform: rotate(45deg);
      pointer-events: none;
    }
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
export class BlockLayoutSwitchComponent {
  readonly service = inject(BlockLayoutService);
  readonly listId = `ordpool-block-layout-${nextListId++}`;
  readonly articleUrl = new RelativeUrlPipe(inject(StateService)).transform(BLOCK_LAYOUT_ARTICLE);

  readonly options: { value: BlockLayoutKind; label: string }[] = [
    { value: 'block', label: $localize`:@@block-layout.block:Block order` },
    { value: 'fee', label: $localize`:@@block-layout.fee:Fee rate` },
    { value: 'bitmap', label: $localize`:@@block-layout.bitmap:Bitmap` },
  ];

  choose(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (isBlockLayoutKind(value)) {
      this.service.set(value);
    }
  }
}
