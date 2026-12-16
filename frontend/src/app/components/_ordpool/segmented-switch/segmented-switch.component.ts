import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  testId?: string;
  disabled?: boolean;
}

/**
 * A quiet row of mutually exclusive choices: one thin frame, muted labels,
 * the chosen one lifted onto the panel tone with a short orange rule under
 * it. Several of these sit next to a block drawing; bright buttons there
 * would compete with the drawing itself.
 */
@Component({
  selector: 'app-segmented-switch',
  standalone: true,
  template: `
    <div class="segmented" role="group" [attr.aria-label]="ariaLabel">
      @for (option of options; track option.value) {
        <button type="button" class="segment" [class.active]="option.value === value"
          [attr.aria-pressed]="option.value === value" [disabled]="option.disabled"
          [attr.data-testid]="option.testId || null" (click)="pick(option)">{{ option.label }}</button>
      }
    </div>
  `,
  styles: [`
    :host { display: inline-flex; }
    .segmented { display: inline-flex; border: 1px solid var(--panel-border); }
    .segment {
      position: relative;
      background: transparent;
      border: 0;
      color: rgba(255, 255, 255, 0.6);
      font-size: 13px;
      line-height: 1;
      padding: 7px 11px;
      white-space: nowrap;
      cursor: pointer;
      transition: color 120ms ease, background-color 120ms ease;
    }
    .segment + .segment { border-left: 1px solid var(--panel-border); }
    .segment:hover:not(:disabled):not(.active) { color: #fff; background: var(--panel-hover); }
    .segment.active { color: #fff; background: var(--panel-bg); cursor: default; }
    .segment.active::after {
      content: '';
      position: absolute;
      left: 11px;
      right: 11px;
      bottom: 0;
      height: 2px;
      background: var(--primary);
    }
    .segment:disabled { opacity: 0.35; cursor: not-allowed; }
    .segment:focus-visible { outline: 1px solid var(--primary); outline-offset: -1px; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SegmentedSwitchComponent<T extends string> {
  @Input() options: SegmentedOption<T>[] = [];
  @Input() value: T | null = null;
  @Input() ariaLabel = '';
  @Output() valueChange = new EventEmitter<T>();

  pick(option: SegmentedOption<T>): void {
    if (option.disabled || option.value === this.value) return;
    this.valueChange.emit(option.value);
  }
}
