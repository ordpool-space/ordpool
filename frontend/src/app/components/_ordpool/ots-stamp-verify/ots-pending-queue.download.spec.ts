import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { assembleOtsFile } from 'ordpool-parser';

import { OtsPendingQueueComponent } from './ots-pending-queue.component';
import { bytesToBase64, OtsLocalCalendar, OtsLocalStamp, OtsStoreService } from './ots-store.service';

const HASH = 'ab'.repeat(32);
const SHA256 = 0x08;
const PENDING_TAG = [0x00, 0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e];
const BITCOIN_TAG = [0x00, 0x05, 0x88, 0x96, 0x0d, 0x73, 0xd7, 0x19, 0x01];

/** One sha256, then the calendar's "pending" marker with a one-letter URL. */
const pendingBody = (letter: number): number[] => [SHA256, ...PENDING_TAG, 0x02, 0x01, letter];
/** One sha256, then a Bitcoin attestation for block `height` (below 128). */
const publishedBody = (height: number): number[] => [SHA256, ...BITCOIN_TAG, 0x01, height];
/** Ends before any attestation. */
const CUT_OFF = [SHA256];

const base64 = (body: number[]): string => bytesToBase64(new Uint8Array(body));

function calendar(nickname: string, pending: number[], published: number[] | null): OtsLocalCalendar {
  return {
    nickname, uri: `https://${nickname}.example`, pendingBase64: base64(pending), commitmentHex: 'cd',
    upgradedBase64: published && base64(published), lastCheckedAt: 1, lastResult: published ? 'published' : 'pending', errorMessage: null,
  };
}

describe('OtsPendingQueueComponent download', () => {
  let fixture: ComponentFixture<OtsPendingQueueComponent>;
  let stamps: BehaviorSubject<OtsLocalStamp[]>;
  let files: Blob[];
  const remove = jest.fn();

  function show(...calendars: OtsLocalCalendar[]): void {
    stamps = new BehaviorSubject<OtsLocalStamp[]>([{
      id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', fileHashHex: HASH, submittedAt: 0, calendars,
      status: 'ready', readyAt: 1, downloadedAt: null, downloadCount: 0,
    }]);
    TestBed.configureTestingModule({
      declarations: [OtsPendingQueueComponent],
      providers: [{ provide: OtsStoreService, useValue: {
        stamps$: () => stamps,
        update: (id: string, mutator: (s: OtsLocalStamp) => OtsLocalStamp) => stamps.next(stamps.value.map((s) => s.id === id ? mutator(s) : s)),
        canClear: (s: OtsLocalStamp) => s.downloadCount > 0,
        remove,
      } }],
      schemas: [NO_ERRORS_SCHEMA],
    });
    fixture = TestBed.createComponent(OtsPendingQueueComponent);
    fixture.detectChanges();
  }

  function clickDownload(): void {
    (fixture.nativeElement.querySelector('[data-testid="ots-download"]') as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  const notices = (): string[] => Array.from(
    (fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="ots-download-notice"]'), (e) => (e.textContent ?? '').trim());

  async function bytesOf(blob: Blob): Promise<number[]> {
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
    return Array.from(new Uint8Array(buffer));
  }

  const fileOf = (...bodies: number[][]): number[] =>
    Array.from(assembleOtsFile(new Uint8Array(32).fill(0xab), bodies.map((b) => new Uint8Array(b))));

  beforeEach(() => {
    files = [];
    remove.mockClear();
    URL.createObjectURL = jest.fn((blob: Blob) => { files.push(blob); return 'blob:x'; });
    URL.revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('every answer readable: all calendars are in the file, and nothing is said', async () => {
    show(calendar('alice', pendingBody(0x61), publishedBody(7)), calendar('bob', pendingBody(0x62), null));
    clickDownload();
    expect(files).toHaveLength(1);
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(7)], pendingBody(0x62)));
    expect(notices()).toEqual([]);
    expect(stamps.value[0].downloadCount).toBe(1);
  });

  it('one answer unreadable: it is left out and named, the others are in the file, the stored answers stay', async () => {
    const calendars = [calendar('alice', CUT_OFF, publishedBody(7)), calendar('bob', pendingBody(0x62), publishedBody(8))];
    show(...calendars);
    clickDownload();
    expect(files).toHaveLength(1);
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(8)]));
    expect(notices()).toEqual(['The answer of alice could not be read, so it is not part of this file.']);
    expect(stamps.value[0].calendars).toEqual(calendars);
    expect(stamps.value[0].downloadCount).toBe(1);
  });

  it('no answer readable: no file, one sentence, the entry stays as it is', () => {
    show(calendar('alice', CUT_OFF, publishedBody(7)), calendar('bob', CUT_OFF, publishedBody(8)));
    const before = stamps.value;
    clickDownload();
    expect(files).toEqual([]);
    expect(notices()).toEqual(['None of the calendar answers could be read, so there is no file to download yet.']);
    expect(stamps.value).toBe(before);
    expect(remove).not.toHaveBeenCalled();
  });

  it('the only published answer unreadable: the file is no receipt yet, the row says so, and the entry does not count as downloaded', async () => {
    show(calendar('alice', CUT_OFF, publishedBody(7)), calendar('bob', pendingBody(0x62), null));
    clickDownload();
    expect(await bytesOf(files[0])).toEqual(fileOf(pendingBody(0x62)));
    expect(notices()).toEqual([
      'The answer of alice could not be read, so it is not part of this file.',
      'This file does not prove the time yet, because the published answer is missing. Keep this entry and try again later.',
    ]);
    expect(stamps.value[0].downloadCount).toBe(0);
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Clear this entry');
  });
});
