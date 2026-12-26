import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, Input, NgZone, OnDestroy } from '@angular/core';
import { formatDateTime } from 'ordpool-sdk';

/**
 * A moment as every family page shows it, in the visitor's time zone:
 * `today 14:32` on the current day, `2026-11-04 14:32` on every other, the
 * full date and time in the tooltip. "today" turns into the date at midnight,
 * also on a page that stays open.
 */
@Component({
  selector: 'app-ordpool-moment',
  template: '<span class="text-nowrap" [title]="shown?.title ?? \'\'">{{ shown?.text }}</span>',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class OrdpoolMomentComponent implements OnDestroy {
  private cd = inject(ChangeDetectorRef);
  private zone = inject(NgZone);
  private midnight: ReturnType<typeof setTimeout> | undefined;
  private moment: Date | null = null;

  shown: { text: string; title: string } | null = null;

  /** A date, its ISO text, or milliseconds. Shows nothing for a value that is no date. */
  @Input() set at(value: Date | string | number | null | undefined) {
    const date = value === null || value === undefined ? null : new Date(value);
    this.moment = date && !Number.isNaN(date.getTime()) ? date : null;
    this.show();
  }

  ngOnDestroy(): void {
    clearTimeout(this.midnight);
  }

  private show(): void {
    clearTimeout(this.midnight);
    if (!this.moment) { this.shown = null; return; }
    const now = new Date();
    this.shown = formatDateTime(this.moment, now);
    if (this.shown.text === this.shown.title) { return; }
    const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    // Outside the zone: a timer of hours would keep the application from ever being stable.
    this.zone.runOutsideAngular(() => {
      this.midnight = setTimeout(() => { this.show(); this.cd.detectChanges(); }, nextDay.getTime() - now.getTime());
    });
  }
}
