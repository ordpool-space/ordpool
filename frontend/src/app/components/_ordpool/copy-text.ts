import { signal } from '@angular/core';

/** The clipboard of a page: what it took last, and what it did not take, which the page then shows in full to copy by hand. */
export class CopyText {
  readonly copied = signal<string | null>(null);
  readonly notCopied = signal<string | null>(null);

  /** `done` runs once the clipboard has it. */
  copy(text: string, done: () => void = () => undefined): void {
    const failed = (): void => { this.copied.set(null); this.notCopied.set(text); };
    try {
      navigator.clipboard.writeText(text).then(() => { this.notCopied.set(null); this.copied.set(text); done(); }, failed);
    } catch {
      // A browser without a clipboard (a page that is not secure) throws before there is a promise.
      failed();
    }
  }

  reset(): void {
    this.copied.set(null);
    this.notCopied.set(null);
  }
}
