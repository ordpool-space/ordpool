import { ChangeDetectorRef, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { assembleOtsFile, parseOtsFile } from 'ordpool-parser';

import { OtsPendingQueueComponent } from './ots-pending-queue.component';
import { calendar, CUT_OFF, HASH, HTML, pendingBody, publishedBody, SHA256, useNodeCrypto } from './ots-answers.fixture';
import { OtsLocalCalendar, OtsLocalStamp, OtsStoreService } from './ots-store.service';

describe('OtsPendingQueueComponent download', () => {
  useNodeCrypto();

  let fixture: ComponentFixture<OtsPendingQueueComponent>;
  let stamps: BehaviorSubject<OtsLocalStamp[]>;
  let files: Blob[];
  const remove = jest.fn();

  function show(...calendars: OtsLocalCalendar[]): void {
    showAs('ready', ...calendars);
  }

  function showAs(status: OtsLocalStamp['status'], ...calendars: OtsLocalCalendar[]): void {
    stamps = new BehaviorSubject<OtsLocalStamp[]>([{
      id: 's1', filename: 'a.txt', fileHashAlgo: 'sha256', fileHashHex: HASH, submittedAt: 0, calendars,
      status, readyAt: 1, downloadedAt: null, downloadCount: 0,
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

  /** The parser hashes asynchronously, so the click is done once a notice list for the row exists. */
  async function clickAndWait(selector: string): Promise<void> {
    fixture.componentInstance.downloadNotices = {};
    (fixture.nativeElement.querySelector(selector) as HTMLButtonElement).click();
    while (!fixture.componentInstance.downloadNotices['s1']) await new Promise((r) => setTimeout(r));
    await new Promise((r) => setTimeout(r));
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
  }
  const clickDownload = (): Promise<void> => clickAndWait('[data-testid="ots-download"]');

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
    show(calendar('alice', pendingBody(0x61), publishedBody(7), 7), calendar('bob', pendingBody(0x62), null));
    await clickDownload();
    expect(files).toHaveLength(1);
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(7)], pendingBody(0x62)));
    expect(notices()).toEqual([]);
    expect(stamps.value[0].downloadCount).toBe(1);
  });

  it('one answer unreadable: it is left out and named, the others are in the file, the stored answers stay', async () => {
    const calendars = [calendar('alice', CUT_OFF, publishedBody(7), 7), calendar('bob', pendingBody(0x62), publishedBody(8), 8)];
    show(...calendars);
    await clickDownload();
    expect(files).toHaveLength(1);
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(8)]));
    expect(notices()).toEqual(['The answer of alice could not be read, so it is not part of this file.']);
    expect(stamps.value[0].calendars).toEqual(calendars);
    expect(stamps.value[0].downloadCount).toBe(1);
  });

  it('no answer readable: no file, one sentence, the entry stays as it is', async () => {
    show(calendar('alice', CUT_OFF, publishedBody(7)), calendar('bob', CUT_OFF, publishedBody(8)));
    const before = stamps.value;
    await clickDownload();
    expect(files).toEqual([]);
    expect(notices()).toEqual(['None of the calendar answers could be read, so there is no file to download yet.']);
    expect(stamps.value).toBe(before);
    expect(remove).not.toHaveBeenCalled();
  });

  it('the only published answer unreadable: the file is no receipt yet, the row says so, and the entry does not count as downloaded', async () => {
    show(calendar('alice', CUT_OFF, publishedBody(7)), calendar('bob', pendingBody(0x62), null));
    await clickDownload();
    expect(await bytesOf(files[0])).toEqual(fileOf(pendingBody(0x62)));
    expect(notices()).toEqual([
      'The answer of alice could not be read, so it is not part of this file.',
      'This file does not prove the time yet, because the published answer is missing. Keep this entry and try again later.',
    ]);
    expect(stamps.value[0].downloadCount).toBe(0);
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Clear this entry');
  });

  it.each([
    ['a page instead of a proof', HTML],
    ['a proof that is cut off', publishedBody(7).slice(0, -1)],
    ['an answer that starts with a second branch', [0xff, ...publishedBody(7), ...publishedBody(7)]],
  ])('a stored published answer is %s: it is left out and named, and the file reads', async (_name, body) => {
    show(calendar('alice', [0x00, ...pendingBody(0x61).slice(2)], body), calendar('bob', pendingBody(0x62), publishedBody(8), 8));
    await clickDownload();
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(8)]));
    await expect(parseOtsFile(new Uint8Array(await bytesOf(files[0])))).resolves.toBeDefined();
    expect(notices()).toEqual(['The answer of alice could not be read, so it is not part of this file.']);
    expect(stamps.value[0].downloadCount).toBe(1);
  });

  it('the ready box and the sentence that the file proves nothing yet never stand together', async () => {
    const readyBox = (): Element | null => (fixture.nativeElement as HTMLElement).querySelector('[data-testid="ots-ready"]');
    const draw = (): void => {
      fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();
    };
    show(calendar('alice', pendingBody(0x61), publishedBody(7)));
    expect(readyBox()).not.toBeNull();
    await clickDownload();
    draw();
    expect(notices()).toEqual([
      'This file does not prove the time yet, because it could not be matched with a Bitcoin block. Keep this entry and try again later.',
    ]);
    expect(readyBox()).toBeNull();
    // The entry is still ready and can be downloaded again.
    expect(stamps.value[0].status).toBe('ready');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="ots-download"]')).not.toBeNull();

    // The answer has been compared with its block.
    stamps.next(stamps.value.map((s) => ({ ...s, calendars: [calendar('alice', pendingBody(0x61), publishedBody(7), 7)] })));
    draw();
    expect(notices()).toEqual([]);
    expect(readyBox()?.textContent).toContain('1 of 1 calendar');
  });

  it('the proven answer cannot be read and the others prove nothing: the sentence stands, the ready box does not', async () => {
    show(calendar('alice', CUT_OFF, publishedBody(7), 7), calendar('bob', pendingBody(0x62), null));
    await clickDownload();
    expect(notices()).toEqual([
      'The answer of alice could not be read, so it is not part of this file.',
      'This file does not prove the time yet, because the published answer is missing. Keep this entry and try again later.',
    ]);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="ots-ready"]')).toBeNull();
  });

  it('a later file with a proven answer in it takes the sentence away', async () => {
    show(calendar('alice', pendingBody(0x61), null), calendar('bob', CUT_OFF, publishedBody(8)));
    await clickDownload();
    expect(notices()).toHaveLength(2);
    stamps.next(stamps.value.map((s) => ({ ...s, calendars: [s.calendars[0], calendar('bob', pendingBody(0x62), publishedBody(8), 8)] })));
    fixture.detectChanges();
    await clickDownload();
    expect(notices()).toEqual([]);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="ots-ready"]')).not.toBeNull();
  });

  it('a published answer never compared with its block: it is in the file, the row says so, and the entry does not count as downloaded', async () => {
    show(calendar('alice', pendingBody(0x61), publishedBody(7)));
    await clickDownload();
    expect(await bytesOf(files[0])).toEqual(fileOf([SHA256, ...publishedBody(7)]));
    expect(notices()).toEqual([
      'This file does not prove the time yet, because it could not be matched with a Bitcoin block. Keep this entry and try again later.',
    ]);
    expect(stamps.value[0].downloadCount).toBe(0);
  });

  it('pending export: an unreadable first answer is left out and named, also while the row is waiting', async () => {
    showAs('queued', calendar('alice', HTML, null), calendar('bob', pendingBody(0x62), null));
    await clickAndWait('.ots-power-user button');
    expect(await bytesOf(files[0])).toEqual(fileOf(pendingBody(0x62)));
    expect(notices()).toEqual(['The answer of alice could not be read, so it is not part of this file.']);
  });

  it('pending export: it carries the first answer of a calendar, also when a published one is stored', async () => {
    showAs('queued', { ...calendar('alice', pendingBody(0x61), publishedBody(7)), lastResult: 'error' });
    await clickAndWait('.ots-power-user button');
    expect(await bytesOf(files[0])).toEqual(fileOf(pendingBody(0x61)));
  });

  it('an answer a check refused does not count as an anchor in the row', () => {
    show({ ...calendar('alice', pendingBody(0x61), HTML), lastResult: 'error' }, calendar('bob', pendingBody(0x62), publishedBody(8), 8));
    expect((fixture.nativeElement as HTMLElement).textContent).toMatch(/1 of 2 calendars\s+anchored/);
    expect(fixture.nativeElement.querySelectorAll('.ots-stamp-calendar.is-published')).toHaveLength(1);
  });
});
