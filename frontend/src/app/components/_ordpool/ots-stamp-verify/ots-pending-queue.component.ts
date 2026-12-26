import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { Subject, takeUntil } from 'rxjs';

import { assembleOtsFile, hexToBytes } from 'ordpool-parser';

import { readCalendarBranch } from './ots-proof-check';
import {
  OtsLocalCalendar,
  OtsLocalStamp,
  OtsStoreService,
  isPublished,
} from './ots-store.service';

/*
Test cases:
- One pending stamp: row with 3 spinners, "Cancel & forget" action.
- Stamp flips to 'ready': row turns green, primary "Download .ots file" button shows.
- After download: button calms, "Clear this entry" appears.
- Two pending stamps: both rows visible, polling advances both.
- 'failed' stamp (48h): row greyed, "Re-stamp" / "Cancel & forget" actions.
*/

@Component({
  selector: 'app-ots-pending-queue',
  templateUrl: './ots-pending-queue.component.html',
  styleUrls: ['./ots-pending-queue.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class OtsPendingQueueComponent implements OnInit, OnDestroy {

  private store = inject(OtsStoreService);
  private cdr = inject(ChangeDetectorRef);
  private destroy$ = new Subject<void>();

  stamps: OtsLocalStamp[] = [];
  readonly isPublished = isPublished;

  /** What the last download of a stamp left out, by stamp id. */
  downloadNotices: Record<string, string[]> = {};

  /** Why the last downloaded file of a stamp proves no time, and the calendars in that file, by stamp id. */
  private unprovenDownloads: Record<string, { reason: string; uris: string[] }> = {};

  /** The reason above, until the answer of a calendar in that file has been compared with its block. */
  unprovenNotice(s: OtsLocalStamp): string | null {
    const last = this.unprovenDownloads[s.id];
    if (!last) return null;
    return s.calendars.some(c => c.provenHeight !== undefined && last.uris.includes(c.uri)) ? null : last.reason;
  }

  ngOnInit(): void {
    this.store.stamps$()
      .pipe(takeUntil(this.destroy$))
      .subscribe(s => {
        this.stamps = s;
        this.updateTabTitle(s);
        this.cdr.markForCheck();
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.resetTabTitle();
  }

  /** Legacy helper kept for any old localStorage row that pre-dates the
   *  nickname field; new rows always carry `nickname` directly. */
  private shortHost(uri: string): string {
    try { return new URL(uri).hostname.split('.')[0]; }
    catch { return uri; }
  }

  calendarStatusLabel(c: OtsLocalStamp['calendars'][number]): string {
    if (isPublished(c)) return 'published';
    if (c.lastResult === 'never-checked') return 'queued';
    if (c.lastResult === 'pending') return 'still pending';
    if (c.lastResult === 'not-found') return 'not found at this calendar';
    if (c.lastResult === 'error') return c.errorMessage ?? 'error';
    return 'queued';
  }

  readyCount(s: OtsLocalStamp): number {
    return s.calendars.filter(isPublished).length;
  }

  pendingHosts(s: OtsLocalStamp): string {
    return s.calendars
      .filter(c => !isPublished(c))
      .map(c => c.nickname || this.shortHost(c.uri))
      .join(', ');
  }

  isStuck(s: OtsLocalStamp): boolean {
    return s.status === 'queued' && Date.now() - s.submittedAt > 6 * 60 * 60 * 1000;
  }

  canClear(s: OtsLocalStamp): boolean {
    return this.store.canClear(s);
  }

  cancel(stamp: OtsLocalStamp): void {
    if (!confirm(`Forget the pending stamp for "${stamp.filename}"? This cannot be undone.`)) return;
    this.store.remove(stamp.id);
  }

  clear(stamp: OtsLocalStamp): void {
    if (!this.canClear(stamp)) return;
    if (!confirm(`Clear "${stamp.filename}" from this list? Make sure you've saved the .ots file somewhere safe -- once cleared, the row is gone.`)) return;
    this.store.remove(stamp.id);
  }

  /**
   * Saves every calendar answer that can be read as one .ots file. A stored
   * answer that cannot be read is left out and named in the row; it stays in
   * the browser.
   */
  async download(stamp: OtsLocalStamp): Promise<void> {
    const branches = await this.saveReadable(stamp, stamp.calendars, stamp.filename + '.ots');
    if (branches.length === 0) return;
    // Without an answer that was compared with its block the file does not
    // prove anything yet. The entry then keeps its "not downloaded" state, so
    // it cannot be cleared.
    if (!branches.some(c => c.provenHeight !== undefined)) {
      const reason = branches.some(c => c.upgradedBase64)
        ? 'This file does not prove the time yet, because it could not be matched with a Bitcoin block. Keep this entry and try again later.'
        : 'This file does not prove the time yet, because the published answer is missing. Keep this entry and try again later.';
      this.unprovenDownloads[stamp.id] = { reason, uris: branches.map(c => c.uri) };
      this.cdr.markForCheck();
      return;
    }
    this.store.update(stamp.id, s => ({
      ...s,
      downloadedAt: Date.now(),
      downloadCount: s.downloadCount + 1,
    }));
  }

  /** Power-user export: every calendar's raw pending body, no upgrades. */
  async downloadPendingRaw(stamp: OtsLocalStamp): Promise<void> {
    await this.saveReadable(stamp, stamp.calendars.map(c => ({ ...c, upgradedBase64: null })), stamp.filename + '.pending.ots');
  }

  /** Saves the readable answers as one file, names the others, and returns the calendars in the file. */
  private async saveReadable(stamp: OtsLocalStamp, calendars: OtsLocalCalendar[], filename: string): Promise<OtsLocalCalendar[]> {
    const fileHash = hexToBytes(stamp.fileHashHex);
    const saved: OtsLocalCalendar[] = [];
    const subtrees: Uint8Array[] = [];
    const unreadable: string[] = [];
    delete this.unprovenDownloads[stamp.id];
    for (const c of calendars) {
      if (!c.pendingBase64 && !c.upgradedBase64) continue;
      try {
        subtrees.push((await readCalendarBranch(fileHash, c)).bytes);
        saved.push(c);
      } catch {
        unreadable.push(`The answer of ${c.nickname || this.shortHost(c.uri)} could not be read, so it is not part of this file.`);
      }
    }
    if (saved.length === 0 && unreadable.length > 0) {
      this.downloadNotices[stamp.id] = ['None of the calendar answers could be read, so there is no file to download yet.'];
    } else {
      this.downloadNotices[stamp.id] = unreadable;
    }
    if (saved.length > 0) this.triggerDownload(assembleOtsFile(fileHash, subtrees), filename);
    this.cdr.markForCheck();
    return saved;
  }

  private triggerDownload(bytes: Uint8Array, filename: string): void {
    const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.opentimestamps' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  private updateTabTitle(stamps: OtsLocalStamp[]): void {
    if (typeof document === 'undefined') return;
    const queued = stamps.filter(s => s.status === 'queued').length;
    const ready  = stamps.filter(s => s.status === 'ready' && s.downloadCount === 0).length;
    const base = (document.title || 'mempool - Bitcoin Explorer').replace(/^\([^)]+\)\s*/, '');
    if (ready > 0) {
      document.title = `(${ready} stamp${ready === 1 ? '' : 's'} ready) ` + base;
    } else if (queued > 0) {
      document.title = `(${queued} stamp${queued === 1 ? '' : 's'} pending) ` + base;
    } else {
      document.title = base;
    }
  }

  private resetTabTitle(): void {
    if (typeof document === 'undefined') return;
    document.title = (document.title || '').replace(/^\([^)]+\)\s*/, '');
  }
}
