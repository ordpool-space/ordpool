import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { formatSatAmount } from 'ordpool-sdk';
import { BlockLayoutKind } from '@components/_ordpool/block-layout/block-layout';
import { SegmentedOption, SegmentedSwitchComponent } from '@components/_ordpool/segmented-switch/segmented-switch.component';
import { OrdpoolCountPipe } from '@components/_ordpool/formats.pipe';
import { drawDemo } from './demo-block';

/** Pause between two squares while the demo plays. */
export const DEMO_STEP_MS = 450;

/**
 * A small block that fills up square by square, for each of the three
 * layouts. It keeps its own choice: trying a layout here does not change how
 * the reader's block pages look. It starts complete, so nothing moves until
 * the reader asks for it.
 */
@Component({
  selector: 'app-block-layout-demo',
  standalone: true,
  imports: [OrdpoolCountPipe, SegmentedSwitchComponent],
  templateUrl: './block-layout-demo.component.html',
  styleUrls: ['./block-layout-demo.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockLayoutDemoComponent {
  readonly options: SegmentedOption<BlockLayoutKind>[] = [
    { value: 'block', label: 'Block order', testId: 'demo-block' },
    { value: 'fee', label: 'Fee rate', testId: 'demo-fee' },
    { value: 'bitmap', label: 'Bitmap', testId: 'demo-bitmap' },
  ];

  readonly layout = signal<BlockLayoutKind>('block');
  readonly drawing = computed(() => drawDemo(this.layout()));
  readonly total = computed(() => this.drawing().squares.length);
  /** How many squares are placed. */
  readonly placed = signal(this.total());
  readonly playing = signal(false);
  readonly current = computed(() => this.drawing().squares[this.placed() - 1] ?? null);

  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.pause());
  }

  choose(layout: BlockLayoutKind): void {
    this.pause();
    this.layout.set(layout);
    this.placed.set(this.total());
  }

  play(): void {
    this.pause();
    if (this.placed() === this.total()) {
      this.placed.set(0);
    }
    this.playing.set(true);
    this.timer = setInterval(() => {
      this.placed.update((n) => n + 1);
      if (this.placed() >= this.total()) {
        this.pause();
      }
    }, DEMO_STEP_MS);
  }

  pause(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.playing.set(false);
  }

  /** One square further, or back to the first once the block is full. */
  step(): void {
    this.pause();
    this.placed.update((n) => (n >= this.total() ? 1 : n + 1));
  }

  readonly sat = formatSatAmount;
}
