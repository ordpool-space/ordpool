import { Injectable, OnDestroy } from '@angular/core';
import { fromEvent, Subscription, timer } from 'rxjs';
import { filter } from 'rxjs/operators';
import { hexToBytes, OtsBitcoinAttestation } from 'ordpool-parser';
import { environment } from '@environments/environment';

import { checkBitcoinAttestation, readCalendarBranch } from './ots-proof-check';
import {
  OtsLocalCalendar,
  OtsLocalStamp,
  OtsStoreService,
  bytesToBase64,
  isPublished,
} from './ots-store.service';

/*
Test cases:
- Tab visible with 1 queued stamp: GET /timestamp/<commitment> for each
  calendar every 60s; the stamp is 'ready' once one answer leads to the Merkle
  root of its block. Any other answer leaves it queued.
- Tab hidden: polling pauses; resumes immediately on visibilitychange.
- Several stamps: they take turns, the calendars of one stamp are asked together.
- Stamp older than 48h whose stored answer proves nothing: the calendar is
  asked once more, once per stamp and calendar, across reloads and tabs.
- Stamp older than 48h, still no calendar published: marked as 'failed',
  polling stops for that stamp.
- 3 calendars, alice publishes first: stamp flips to 'ready' immediately,
  poller keeps asking bob/finney every 60s for 90 s and then every 10 minutes
  until the stamp is 48h old, because the row promises to add their anchors to
  the next download.
*/

const POLL_INTERVAL_MS = 60_000;
const MULTI_ANCHOR_GRACE_MS = 90_000;
/** How long a ready stamp leaves a calendar alone between two questions, once the grace is over. */
const FOLLOW_UP_INTERVAL_MS = 10 * 60_000;
/** After this long the next stamp gets its turn, so one silent request cannot hold up the others. */
const TURN_LIMIT_MS = 30_000;
/**
 * How long a tab waits before it reads back its own mark. A write reaches the
 * other tabs with a delay, so two tabs can both believe they were first; after
 * the wait all of them see the same, last mark.
 */
const MARK_SETTLE_MS = 2_000;
const STUCK_TIMEOUT_MS = 48 * 60 * 60 * 1000;

/**
 * A calendar answers "Not found" for a commitment it does not hold, and also,
 * briefly, for one it has only written to its journal (opentimestamps-server
 * 1e955ea3, otsserver/rpc.py:172-188, issue #10); it marks that answer
 * cacheable for 60 s. Five poll intervals is our choice of how long "Not
 * found" still counts as pending after the stamp was submitted.
 */
export const NOT_FOUND_GRACE_MS = 5 * POLL_INTERVAL_MS;

/** What one calendar's JSON answer from our upgrade proxy means for a stamp. */
export function calendarResultFromProxy(status: unknown, submittedAt: number, now: number): 'pending' | 'not-found' {
  if (status === 'not-found' && now - submittedAt >= NOT_FOUND_GRACE_MS) return 'not-found';
  return 'pending';
}

/** What one check of a calendar found. Only a proof carries bytes to store. */
type CalendarAnswer =
  | { result: 'published'; errorMessage: null; upgradedBase64: string; provenHeight: number }
  | { result: 'pending' | 'not-found' | 'error'; errorMessage: string | null };

@Injectable({ providedIn: 'root' })
export class OtsPollerService implements OnDestroy {

  private tickSub: Subscription | null = null;
  private visibilitySub: Subscription | null = null;
  private apiBase = environment.apiBaseUrl || '';
  private ticking = false;
  private inflight = new Set<string>();    // stamp.id|calendar.uri keys we're currently fetching

  constructor(private store: OtsStoreService) {
    if (typeof document !== 'undefined') {
      this.visibilitySub = fromEvent(document, 'visibilitychange')
        .pipe(filter(() => document.visibilityState === 'visible'))
        .subscribe(() => this.tick());
    }
    this.start();
  }

  ngOnDestroy(): void {
    this.tickSub?.unsubscribe();
    this.visibilitySub?.unsubscribe();
  }

  private start(): void {
    this.tickSub?.unsubscribe();
    this.tickSub = timer(0, POLL_INTERVAL_MS).subscribe(() => this.tick());
  }

  /** One round over all stamps, one stamp after the other. A round that still runs is not doubled. */
  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const { id } of this.store.snapshot()) {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        // Read at its turn: the turns before it take time, and the row may have changed since.
        const stamp = this.store.snapshot().find(s => s.id === id);
        if (stamp) await this.advanceStamp(stamp, Date.now());
      }
    } finally {
      this.ticking = false;
    }
  }

  private async advanceStamp(stamp: OtsLocalStamp, now: number): Promise<void> {
    if (stamp.status === 'failed') return;

    if (stamp.status === 'queued' && now - stamp.submittedAt > STUCK_TIMEOUT_MS) {
      this.store.update(stamp.id, s => s.status === 'queued' ? { ...s, status: 'failed' } : s);
      return;
    }

    const turn: Promise<void>[] = [];
    for (const cal of stamp.calendars) {
      if (!this.isDue(stamp, cal, now)) continue;
      const key = stamp.id + '|' + cal.uri;
      if (this.inflight.has(key)) continue;
      this.inflight.add(key);
      turn.push(this.upgradeOne(stamp, cal.uri).finally(() => this.inflight.delete(key)));
    }
    if (turn.length === 0) return;
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(turn),
      new Promise<void>(resolve => { limit = setTimeout(resolve, TURN_LIMIT_MS); }),
    ]);
    clearTimeout(limit);
  }

  /**
   * `lastCheckedAt` is stored with the row, so the pause between two questions
   * also holds after a reload and across tabs.
   */
  private isDue(stamp: OtsLocalStamp, cal: OtsLocalCalendar, now: number): boolean {
    if (cal.provenHeight !== undefined) return false;
    // A stored answer still has to be compared with its block, however old it is.
    if (isPublished(cal)) return true;
    if (stamp.status === 'queued') return true;
    if (now - stamp.submittedAt > STUCK_TIMEOUT_MS) return false;
    return now - (stamp.readyAt ?? 0) < MULTI_ANCHOR_GRACE_MS || now - cal.lastCheckedAt >= FOLLOW_UP_INTERVAL_MS;
  }

  /**
   * Gets one calendar's proof for a stamp and records what it is worth. A
   * stored answer that was never compared with its block is checked first; the
   * calendar is asked again only when that answer proves nothing.
   */
  private async upgradeOne(stamp: OtsLocalStamp, calendarUri: string): Promise<void> {
    const cal = stamp.calendars.find(c => c.uri === calendarUri);
    if (!cal || !cal.commitmentHex) return;
    if (cal.upgradedBase64) {
      const stored = await this.checkAnswer(stamp, cal, cal.upgradedBase64);
      if (stored.result === 'pending') return;   // block not available now, the next tick checks again
      if (stored.result === 'published') {
        this.record(stamp, calendarUri, stored);
        return;
      }
      if (Date.now() - stamp.submittedAt > STUCK_TIMEOUT_MS && !(await this.mayAskLate(stamp, calendarUri))) {
        this.record(stamp, calendarUri, stored);
        return;
      }
    }
    this.record(stamp, calendarUri, await this.askCalendar(stamp, cal));
  }

  /**
   * After the 48 hours a calendar gets one last question for a stored answer
   * that proves nothing. The mark is stored first, and without it in the
   * storage nothing is asked: a reload could otherwise ask again.
   */
  private async mayAskLate(stamp: OtsLocalStamp, calendarUri: string): Promise<boolean> {
    const mark = crypto.randomUUID();
    const markOf = (s: OtsLocalStamp | undefined): string | undefined => s?.calendars.find(c => c.uri === calendarUri)?.lateQuestionBy;
    if (markOf(this.store.read(stamp.id))) return false;
    const saved = this.store.update(stamp.id, s => ({
      ...s, calendars: s.calendars.map(c => c.uri === calendarUri ? { ...c, lateQuestionBy: mark } : c),
    }));
    if (!saved) return false;
    await new Promise(resolve => setTimeout(resolve, MARK_SETTLE_MS));
    return markOf(this.store.read(stamp.id)) === mark;
  }

  /**
   * Our backend proxy stands between browser and calendar, because public OTS
   * calendars send no Access-Control-Allow-Origin on /timestamp/<commitment>.
   *
   * The lookup key is the commitment (msg at the PendingAttestation node), NOT
   * the file hash. Calendars index their batches by commitment; querying by
   * file hash 404s forever.
   */
  private async askCalendar(stamp: OtsLocalStamp, cal: OtsLocalCalendar): Promise<CalendarAnswer> {
    const calendarHost = (() => {
      try { return new URL(cal.uri).hostname; } catch { return ''; }
    })();
    try {
      const resp = await fetch(`${this.apiBase}/api/v1/ordpool/ots/upgrade/${calendarHost}/${cal.commitmentHex}`, { method: 'GET' });
      if (resp.status !== 200) return { result: 'error', errorMessage: 'HTTP ' + resp.status };
      // The proxy answers 200 for a pending stamp too; we distinguish by
      // Content-Type so Chrome's devtools doesn't log "Failed to load
      // resource: 404" every minute. JSON body = pending, binary = an answer.
      if ((resp.headers.get('content-type') || '').includes('json')) {
        const body = await resp.json().catch(() => null) as { status?: unknown } | null;
        return { result: calendarResultFromProxy(body?.status, stamp.submittedAt, Date.now()), errorMessage: null };
      }
      return await this.checkAnswer(stamp, cal, bytesToBase64(new Uint8Array(await resp.arrayBuffer())));
    } catch (e) {
      return { result: 'error', errorMessage: e instanceof Error ? e.message : 'fetch failed' };
    }
  }

  /**
   * An answer is a proof only when it leads from this file's hash to the
   * Merkle root of a block. A block that cannot be looked up decides nothing,
   * so the calendar stays pending and is asked again.
   */
  private async checkAnswer(stamp: OtsLocalStamp, cal: OtsLocalCalendar, upgradedBase64: string): Promise<CalendarAnswer> {
    let bitcoin: OtsBitcoinAttestation[];
    try {
      ({ bitcoin } = await readCalendarBranch(hexToBytes(stamp.fileHashHex), { ...cal, upgradedBase64 }));
    } catch {
      return { result: 'error', errorMessage: 'the answer could not be read' };
    }
    if (bitcoin.length === 0) return { result: 'error', errorMessage: 'the answer names no Bitcoin block' };
    let undecided = false;
    for (const attestation of bitcoin) {
      const { match, blockheight } = await checkBitcoinAttestation(this.apiBase, attestation);
      if (match) return { result: 'published', errorMessage: null, upgradedBase64, provenHeight: blockheight };
      undecided ||= match === null;
    }
    return undecided
      ? { result: 'pending', errorMessage: null }
      : { result: 'error', errorMessage: 'the answer does not match its Bitcoin block' };
  }

  /** A proof that is already stored stays, whatever a later answer or another tab says. */
  private record(stamp: OtsLocalStamp, calendarUri: string, answer: CalendarAnswer): void {
    const now = Date.now();
    let becameReady = false;
    this.store.update(stamp.id, s => {
      const { result, ...facts } = answer;
      const calendars = s.calendars.map(c =>
        c.uri === calendarUri && c.provenHeight === undefined ? { ...c, ...facts, lastCheckedAt: now, lastResult: result } : c);
      const ready = calendars.some(isPublished);
      becameReady = ready && s.status !== 'ready';
      return {
        ...s,
        calendars,
        status: ready ? 'ready' : s.status === 'ready' ? 'queued' : s.status,
        readyAt: becameReady ? now : ready ? s.readyAt : null,
      };
    });
    if (becameReady) this.notifyReady(stamp.filename);
  }

  /**
   * Browser notification when a stamp transitions to 'ready'. Best-effort:
   * if permission was denied or not requested yet we silently skip; the
   * tab title and queue UI carry the same signal anyway.
   */
  private notifyReady(filename: string): void {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    try {
      new Notification('Your timestamp is ready', {
        body: `"${filename}" is now anchored to Bitcoin. Download the receipt now.`,
        icon: '/resources/ordpool-cube-logo.svg',  // brand-identifies the source in the OS notification center
        tag: 'ots-ready-' + filename,   // tag so multi-stamp doesn't spam
      });
    } catch {
      // Some browsers throw on background-tab notifications; ignore.
    }
  }
}
