import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, Input, OnChanges, OnDestroy } from '@angular/core';
import { createHighlightWorker } from '@app/components/_ordpool/digital-artifact-viewer/code-viewer/create-highlight-worker';

import type { HighlightAnswer, HighlightLanguage, HighlightRequest } from './highlight';

/** How long the highlighter may read a text. The three.js library inscribed on chain takes well under a second. */
export const HIGHLIGHT_TIME_MS = 5_000;

/**
 * Inscribed text, plain at once and coloured as soon as the highlighter is
 * done. It works in a worker, beside the page. Text it does not colour in
 * time stays plain, and complete.
 */
@Component({
  selector: 'app-coloured-code',
  standalone: true,
  template: `<pre class="mb-0">@if (html !== null) {<code class="hljs" [innerHTML]="html"></code>} @else {<code [class.hljs]="language !== null">{{ text }}</code>}</pre>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ColouredCodeComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) text!: string;
  /** What the text is read as; null leaves it plain. */
  @Input({ required: true }) language!: HighlightLanguage | null;

  html: HighlightAnswer = null;

  private cd = inject(ChangeDetectorRef);
  private worker: Worker | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  ngOnChanges(): void {
    this.stop();
    this.html = null;
    // A page rendered on a server has no workers.
    if (this.language === null || typeof Worker === 'undefined') { return; }
    let worker: Worker;
    try {
      worker = this.worker = createHighlightWorker();
    } catch (error) {
      // A browser may forbid workers.
      this.stayPlain((error as Error).message);
      return;
    }
    worker.onmessage = ({ data }: MessageEvent<HighlightAnswer>) => {
      this.stop();
      this.html = data;
      this.cd.markForCheck();
    };
    worker.onerror = (event) => this.stayPlain(event.message ?? 'the worker did not load');
    this.timer = setTimeout(() => this.stop(), HIGHLIGHT_TIME_MS);
    worker.postMessage({ text: this.text, language: this.language } satisfies HighlightRequest);
  }

  ngOnDestroy(): void {
    this.stop();
  }

  private stayPlain(reason: string): void {
    this.stop();
    console.error('Could not colour the code, showing it plain', reason);
  }

  /** Ends the worker, also in the middle of its work. */
  private stop(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }
}
