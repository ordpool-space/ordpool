import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

/** The arrows of a fullscreen button: outwards to enter, inwards to leave. */
@Component({
  selector: 'app-fullscreen-icon',
  template: `
    @if (active) {
      <svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M6.5 2.5 L6.5 6.5 L2.5 6.5 M9.5 2.5 L9.5 6.5 L13.5 6.5 M6.5 13.5 L6.5 9.5 L2.5 9.5 M9.5 13.5 L9.5 9.5 L13.5 9.5"
          fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    } @else {
      <svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M2.5 6 L2.5 2.5 L6 2.5 M10 2.5 L13.5 2.5 L13.5 6 M2.5 10 L2.5 13.5 L6 13.5 M10 13.5 L13.5 13.5 L13.5 10"
          fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    }`,
  styles: [`:host { display: contents; } svg { width: 100%; height: 100%; display: block; }`],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class FullscreenIconComponent {
  @Input({ required: true }) active!: boolean;
}
