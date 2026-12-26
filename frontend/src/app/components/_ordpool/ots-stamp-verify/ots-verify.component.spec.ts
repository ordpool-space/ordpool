import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createHash } from 'crypto';
import { of } from 'rxjs';
import { ReadableStream } from 'stream/web';

import { OrdpoolApiService } from '../../../services/ordinals/ordpool-api.service';
import { OtsVerifyComponent } from './ots-verify.component';
import { OtsCalendarPickerService } from './ots-calendar-picker.service';

/*
Covers the discriminated-union Status state machine in ots-verify.component.ts:

  idle
   |--(1 plain file dropped)--> file-only
   |--(>1 .ots dropped)-------> error("Drop one .ots receipt at a time.")
   |--(multi-chain .ots)------> error("non-Bitcoin chains")
   |--(pending-only .ots)-----> verified (fileMatch: null)
   |--(.ots + original file)--> verified (fileMatch.matchesReceipt: true)
   |
  verified
   |--(matching original dropped)----> verified + fileMatch.matchesReceipt: true
   |--(wrong original dropped)-------> verified + fileMatch.matchesReceipt: false
   |--(.ots dropped to file-zone)----> error("wants ORIGINAL FILE")
   |--(reset() called)---------------> idle

All transitions tested without network: fixtures are inlined as base64,
the calendar-picker is stubbed to skip the /stamp-calendars fetch, and we
deliberately use pending-only receipts (no Bitcoin attestations, so
checkAttestation never fires).
*/

// --- inlined fixtures (small, real on-disk OTS bytes from ordpool-parser/testdata) ---

/** ots_incomplete.txt.ots: pending-only receipt for "The timestamp on this file is incomplete...\n",
 *  single PendingAttestation pointing at alice.btc.calendar.opentimestamps.org. */
const INCOMPLETE_OTS_B64 =
  'AE9wZW5UaW1lc3RhbXBzAABQcm9vZgC/ieLohOiSlAEIBcT2FqjlMQ0Z2TjP12mGTX9MzcLKi0ebEK+DVksJevnwEOdUv5OAan66poDve9ARS/QI8BC1c+iFDP2eY9HwQ/u2/CUOCPEEV8+lxPAIb7GsjU5OsOcAg9/jDS75DI4uLWh0dHBzOi8vYWxpY2UuYnRjLmNhbGVuZGFyLm9wZW50aW1lc3RhbXBzLm9yZw==';

/** ots_hello-world.txt.ots: real anchored receipt, Bitcoin block 358391.
 *  Pre-aggregation 2015-era format -- one Bitcoin tx per submission, so
 *  the merkle-math reports calendar=null, bitcoin={depth:11, leafIndex:1351}.
 *  The verify component's anchor-attribution call path (mempool block
 *  lookup → /ots/tx/:txid) is exercised against stubs in the new tests
 *  below; the real backend has no row for this 2015 anchor, so the
 *  graceful-fallback branch (calendarNickname = null) is the expected
 *  output for this fixture absent any stubbing. */
const HELLO_WORLD_OTS_B64 =
  'AE9wZW5UaW1lc3RhbXBzAABQcm9vZgC/ieLohOiSlAEIA7ogTlDRJuRnTABeBNguhMITZngK8fQ71Uo3gWtqs0AD8cgBAQAAAAHkgvnTLsw7ple2nYmAEIV7VEV6kEl5gv9W+XxOxY5vmAEAAABrSDBFAiEAslOt0dHPkIRDOKR1oE/xP8nnvSQrB3Yt6gf1YIst42cCIACyaMqcM0KzdpzdBiiRMXzc74eqwxC2hV6dk4mOu+jsASECDY5NEH0rM5sAUO/dS0oJJFqgVgSPElOWN06moqsHCcb/////AmUz5gUAAAAAGXapFAvwV9QPu6Z0SGJRX1tVojEN5XcviKyghgEAAAAAABl2qRTwBoisAAAAAAgI8SCph/cWxTORPDFMeONdNYhMrJQ/pCysSdKyxp9AA/hfiAgI8SDexVs0h+Hj9yKkm1WneDIVhieF9KOss5KEYBn3HcZKnQgI8SCyyhj0heCAR44CXas9RktBbA4ey2Ypya786MghTQQkMggI8CARsOkGYRlv9LCBPD7aFBurXpFgSDe996DJ3zfbDjoRmAgI8CDDS8GkoQk//RSMAWseZkdCkU6Tnvq+TT01ZRWRSybZ4ggI8CDD5ufDjGn2ryTCvjTrrEglft5h7AohuVNeREMne+MGRggI8SAHmL+GBuAAJOXV1UvwyWD2Kd+52taRV0VbbyZSwOjegQgI8CA/mtptYLqiRABrsKrVFEitL6+51LZIegmZz/JrkfD1NggI8SDHAwGelZqN0/rvdIm7MoukhVdHWOcJHwFGTrZYcsl1yAgI8CDL/v/1E/+EuRXj/tb515lnZjD4Nk6ipsdVf62UpbXXiAgI8SAL4jcJhZkTur1EYLvd+O0hPnyHc6Sx+s4w+Kz98JO3BQgIAAWIlg1z1xkBA/fvFQ==';

/** ots_incomplete.txt: the actual 63-byte original file that incomplete.txt.ots receipt is for. */
const INCOMPLETE_FILE_B64 =
  'VGhlIHRpbWVzdGFtcCBvbiB0aGlzIGZpbGUgaXMgaW5jb21wbGV0ZSwgYW5kIGNhbiBiZSB1cGdyYWRlZC4K';

/** ots_different-blockchains.txt.ots: multi-chain receipt with KECCAK256 ops (Ethereum)
 *  next to a Bitcoin attestation. */
const MULTICHAIN_OTS_B64 =
  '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';

function b64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Build a File-shaped object the component will actually be able to read in
 *  jsdom. jsdom@20's Blob has gaps (slice().arrayBuffer() throws, Blob.stream()
 *  isn't a real WHATWG ReadableStream). We satisfy the exact methods
 *  ots-verify reaches for: .name, .slice(begin, end).arrayBuffer(),
 *  .arrayBuffer(), .stream() (consumed by sha256Stream's getReader path).
 *  Backed by the underlying Uint8Array; no global mutation. */
function makeFile(name: string, bytes: Uint8Array): File {
  const asBlob = (slice: Uint8Array): Blob => ({
    size: slice.length,
    type: '',
    arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
    text:        async () => new TextDecoder().decode(slice),
    slice:       (a = 0, b = slice.length) => asBlob(slice.slice(a, b)),
    stream: (): ReadableStream<Uint8Array> => {
      let emitted = false;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (emitted) { controller.close(); return; }
          emitted = true;
          controller.enqueue(slice);
        },
      }) as unknown as ReadableStream<Uint8Array>;
    },
  } as unknown as Blob);

  return {
    name,
    ...asBlob(bytes),
  } as unknown as File;
}

function makeCdr(): jest.Mocked<ChangeDetectorRef> {
  return { markForCheck: jest.fn() } as unknown as jest.Mocked<ChangeDetectorRef>;
}

function makePicker(): jest.Mocked<OtsCalendarPickerService> {
  return {
    // Pending-only receipts mean verifyOts only calls picker.pick() for
    // nickname lookup, never the network. Return a single entry so the
    // size > 0 branch is satisfied.
    pick: jest.fn().mockResolvedValue([
      { nickname: 'alice', url: 'https://alice.btc.calendar.opentimestamps.org' },
    ]),
  } as unknown as jest.Mocked<OtsCalendarPickerService>;
}

/** TestBed-based wiring -- the component uses `inject()` for DI which
 *  requires an active injection context, so plain `new` doesn't work.
 *  We configure a minimal module with just the deps we care about
 *  stubbing; we're testing the class as a state machine, not the template. */
function makeComponent() {
  const cdr = makeCdr();
  const picker = makePicker();
  // OrdpoolApiService.getOtsTx$ is invoked from the calendar-attribution
  // lookup path; stub it to always return null (no row found) so tests
  // exercise the "graceful fallback" branch without hitting the real
  // backend or pulling HttpClient into the test module.
  const api = { getOtsTx$: jest.fn().mockReturnValue(of(null)) } as unknown as OrdpoolApiService;
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      OtsVerifyComponent,
      { provide: ChangeDetectorRef,         useValue: cdr },
      { provide: OtsCalendarPickerService,  useValue: picker },
      { provide: OrdpoolApiService,         useValue: api },
    ],
  });
  const comp = TestBed.inject(OtsVerifyComponent);
  return { comp, cdr, picker, api };
}

// --- the state-machine tests ---

describe('OtsVerifyComponent — state machine', () => {

  // Scoped crypto.subtle injection: jsdom@20's window.crypto has
  // randomUUID but no .subtle. The OTS parser uses crypto.subtle.digest
  // for SHA-256/SHA-1 internally, so without this the parse() throws
  // before the component can even reach the verified branch.
  // We borrow Node's webcrypto, install it for this describe block only,
  // and restore the original after. No global mutation outside this file.
  let originalCrypto: Crypto | undefined;
  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { webcrypto } = require('crypto') as { webcrypto: Crypto };
    originalCrypto = (globalThis as { crypto?: Crypto }).crypto;
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  });
  afterAll(() => {
    if (originalCrypto !== undefined) {
      Object.defineProperty(globalThis, 'crypto', { value: originalCrypto, configurable: true });
    }
  });

  it('starts in the idle state', () => {
    const { comp } = makeComponent();
    expect(comp.status.kind).toBe('idle');
  });

  it('idle -> awaiting-receipt: a plain file dropped before any .ots', async () => {
    const { comp } = makeComponent();
    const file = makeFile('hello.txt', new TextEncoder().encode('hello, world'));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([file]);
    expect(comp.status.kind).toBe('awaiting-receipt');
    if (comp.status.kind === 'awaiting-receipt') {
      expect(comp.status.filename).toBe('hello.txt');
    }
  });

  it('file-first then receipt -> verified+fileMatch (true): order does not matter', async () => {
    const { comp } = makeComponent();
    const file = makeFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([file]);
    expect(comp.status.kind).toBe('awaiting-receipt');

    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
    expect(comp.status.kind).toBe('verified');
    if (comp.status.kind === 'verified') {
      expect(comp.status.fileMatch).not.toBeNull();
      expect(comp.status.fileMatch!.matchesReceipt).toBe(true);
      expect(comp.status.fileMatch!.filename).toBe('incomplete.txt');
    }
  });

  it('idle -> error: dropping more than one .ots at a time', async () => {
    const { comp } = makeComponent();
    const a = makeFile('a.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    const b = makeFile('b.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([a, b]);
    expect(comp.status.kind).toBe('error');
    if (comp.status.kind === 'error') {
      expect(comp.status.message).toContain('one .ots');
    }
  });

  it('idle -> verified: multi-chain receipt (Ethereum ops): its Bitcoin attestation counts, the Ethereum one is listed apart', async () => {
    // The parser evaluates keccak256 like python-opentimestamps (mapping
    // B-61), so this receipt parses. Values read from the parser's result.
    const { comp } = makeComponent();
    const ots = makeFile('multi.ots', b64ToUint8Array(MULTICHAIN_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
    expect(comp.status.kind).toBe('verified');
    if (comp.status.kind === 'verified') {
      expect(comp.status.receipt.bitcoinAttestations.map((a) => [a.blockheight, a.expectedMerkleRoot]))
        .toEqual([[455605, '2a19192cf00fb1baeea516b69b3a62195849589b4caafeb6ad6ebba58b9ae69a']]);
      expect(comp.status.receipt.ethereumHeights).toEqual([3283713]);
      expect(comp.status.receipt.litecoinHeights).toEqual([]);
    }
  });

  it('idle -> verified: pending-only .ots receipt parses, no Bitcoin attestations', async () => {
    const { comp, picker } = makeComponent();
    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);

    expect(comp.status.kind).toBe('verified');
    expect(picker.pick).toHaveBeenCalled();   // nickname lookup happened
    if (comp.status.kind === 'verified') {
      expect(comp.status.receipt.fileHashAlgo).toBe('sha256');
      expect(comp.status.receipt.bitcoinAttestations.length).toBe(0);
      expect(comp.status.receipt.pendingCalendars.length).toBeGreaterThan(0);
      expect(comp.status.fileMatch).toBeNull();
    }
  });

  it('idle -> verified+fileMatch (true): .ots and matching original file dropped together', async () => {
    const { comp } = makeComponent();
    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    const file = makeFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots, file]);

    expect(comp.status.kind).toBe('verified');
    if (comp.status.kind === 'verified') {
      expect(comp.status.fileMatch).not.toBeNull();
      expect(comp.status.fileMatch!.matchesReceipt).toBe(true);
      expect(comp.status.fileMatch!.filename).toBe('incomplete.txt');
    }
  });

  it('idle -> verified+fileMatch (false): .ots dropped with the wrong original', async () => {
    const { comp } = makeComponent();
    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    const wrong = makeFile('totally-wrong.txt', new TextEncoder().encode('not the file the receipt is for'));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots, wrong]);

    expect(comp.status.kind).toBe('verified');
    if (comp.status.kind === 'verified') {
      expect(comp.status.fileMatch).not.toBeNull();
      expect(comp.status.fileMatch!.matchesReceipt).toBe(false);
    }
  });

  it('verified -> verified+fileMatch: dropping the original file after a .ots-only verify', async () => {
    const { comp } = makeComponent();
    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
    expect(comp.status.kind).toBe('verified');

    const file = makeFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([file]);

    expect(comp.status.kind).toBe('verified');
    if (comp.status.kind === 'verified') {
      expect(comp.status.fileMatch).not.toBeNull();
      expect(comp.status.fileMatch!.matchesReceipt).toBe(true);
    }
  });

  it('reset() returns to idle and clears the cached receipt + cached file', async () => {
    const { comp } = makeComponent();
    const ots = makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
    expect(comp.status.kind).toBe('verified');

    comp.reset();
    expect(comp.status.kind).toBe('idle');

    // After reset, dropping the original file alone should land in
    // awaiting-receipt (not back into a verified state).
    const file = makeFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
    await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([file]);
    expect(comp.status.kind).toBe('awaiting-receipt');
  });

  describe('a drop while a check is running', () => {
    /** A second pending-only receipt: the first one with another file hash (bytes 33 to 64 of the format). */
    const OTHER_FILE = new TextEncoder().encode('another file');
    const receiptFor = (fileBytes: Uint8Array): Uint8Array => {
      const bytes = b64ToUint8Array(INCOMPLETE_OTS_B64);
      bytes.set(createHash('sha256').update(fileBytes).digest(), 33);
      return bytes;
    };
    const originalFile = (): File => makeFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
    const originalReceipt = (): File => makeFile('incomplete.txt.ots', b64ToUint8Array(INCOMPLETE_OTS_B64));

    /** The file's bytes arrive only after `open()`, like those of a large file. */
    function slowFile(name: string, bytes: Uint8Array): { file: File; open: () => void } {
      const file = makeFile(name, bytes);
      const stream = file.stream.bind(file);
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      (file as { stream: unknown }).stream = () => {
        const reader = stream().getReader();
        return new ReadableStream({ async pull(c) {
          await gate;
          const { done, value } = await reader.read();
          if (done) c.close(); else c.enqueue(value);
        } });
      };
      return { file, open };
    }
    const drop = (comp: OtsVerifyComponent, ...files: File[]): Promise<void> =>
      (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles(files);
    const busyWith = async (comp: OtsVerifyComponent, word: string): Promise<void> => {
      while (!(comp.status.kind === 'busy' && comp.status.message.includes(word))) await new Promise((r) => setTimeout(r));
    };
    const verdict = (comp: OtsVerifyComponent) => comp.status.kind === 'verified'
      ? { receipt: comp.status.receipt.fileHashHex, file: comp.status.fileMatch?.filename, matches: comp.status.fileMatch?.matchesReceipt }
      : comp.status;
    const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

    it('another receipt while the file is hashed: the new receipt stands, without a verdict about the file', async () => {
      const { comp } = makeComponent();
      await drop(comp, originalReceipt());
      const slow = slowFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
      const match = drop(comp, slow.file);
      await busyWith(comp, 'Hashing');
      await drop(comp, makeFile('other.ots', receiptFor(OTHER_FILE)));
      slow.open();
      await match;
      expect(verdict(comp)).toEqual({ receipt: hashOf(OTHER_FILE), file: undefined, matches: undefined });

      await drop(comp, makeFile('other.txt', OTHER_FILE));
      expect(verdict(comp)).toEqual({ receipt: hashOf(OTHER_FILE), file: 'other.txt', matches: true });
    });

    it('another file while the first is hashed: the verdict is about the newer file and the shown receipt', async () => {
      const { comp } = makeComponent();
      await drop(comp, originalReceipt());
      const slow = slowFile('other.txt', OTHER_FILE);
      const first = drop(comp, slow.file);
      await busyWith(comp, 'Hashing');
      await drop(comp, originalFile());
      slow.open();
      await first;
      expect(verdict(comp)).toEqual({ receipt: hashOf(b64ToUint8Array(INCOMPLETE_FILE_B64)), file: 'incomplete.txt', matches: true });
    });

    it('reset while the file is hashed: the page stays empty, and the next file waits for a receipt', async () => {
      const { comp } = makeComponent();
      await drop(comp, originalReceipt());
      const slow = slowFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
      const match = drop(comp, slow.file);
      await busyWith(comp, 'Hashing');
      comp.reset();
      slow.open();
      await match;
      expect(comp.status).toEqual({ kind: 'idle' });
      await drop(comp, originalFile());
      expect(comp.status.kind).toBe('awaiting-receipt');
    });

    it('reset while a first file is hashed: the file is forgotten', async () => {
      const { comp } = makeComponent();
      const slow = slowFile('other.txt', OTHER_FILE);
      const hashing = drop(comp, slow.file);
      await busyWith(comp, 'Hashing');
      comp.reset();
      slow.open();
      await hashing;
      expect(comp.status).toEqual({ kind: 'idle' });
      await drop(comp, originalReceipt());
      expect(verdict(comp)).toMatchObject({ file: undefined });
    });

    it('the receipt while its file is still hashed: both are checked together', async () => {
      const { comp } = makeComponent();
      const slow = slowFile('incomplete.txt', b64ToUint8Array(INCOMPLETE_FILE_B64));
      const hashing = drop(comp, slow.file);
      await busyWith(comp, 'Hashing');
      const both = drop(comp, originalReceipt());
      slow.open();
      await Promise.all([hashing, both]);
      expect(verdict(comp)).toEqual({ receipt: hashOf(b64ToUint8Array(INCOMPLETE_FILE_B64)), file: 'incomplete.txt', matches: true });
    });

    it('the file while its receipt is still checked: both are checked together', async () => {
      const { comp, picker } = makeComponent();
      let open!: () => void;
      picker.pick.mockReturnValueOnce(new Promise((r) => { open = () => r([]); }));
      const checking = drop(comp, originalReceipt());
      await busyWith(comp, 'Parsing');
      await drop(comp, originalFile());
      open();
      await checking;
      expect(verdict(comp)).toEqual({ receipt: hashOf(b64ToUint8Array(INCOMPLETE_FILE_B64)), file: 'incomplete.txt', matches: true });
    });

    it('reset while the dropped file is still being opened: the page stays empty', async () => {
      const { comp } = makeComponent();
      const file = originalReceipt();
      const slice = file.slice.bind(file);
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      (file as { slice: unknown }).slice = (from: number, to: number) => ({ arrayBuffer: () => gate.then(() => slice(from, to).arrayBuffer()) });
      const checking = drop(comp, file);
      comp.reset();
      open();
      await checking;
      expect(comp.status).toEqual({ kind: 'idle' });
    });

    it('an overtaken check that fails says nothing', async () => {
      const { comp, picker } = makeComponent();
      let open!: () => void;
      picker.pick.mockReturnValueOnce(new Promise((r) => { open = () => r([]); }));
      const broken = drop(comp, makeFile('broken.ots', b64ToUint8Array(INCOMPLETE_OTS_B64).slice(0, 70)));
      await busyWith(comp, 'Parsing');
      await drop(comp, originalReceipt());
      open();
      await broken;
      expect(comp.status.kind).toBe('verified');
    });

    it('a receipt that cannot be read takes the older one with it: the next file is not compared with that', async () => {
      const { comp } = makeComponent();
      await drop(comp, originalReceipt());
      await drop(comp, makeFile('broken.ots', b64ToUint8Array(INCOMPLETE_OTS_B64).slice(0, 70)));
      expect(comp.status.kind).toBe('error');
      await drop(comp, originalFile());
      expect(comp.status.kind).toBe('awaiting-receipt');
    });
  });

  // ============================================================
  // Anchored receipt: merkle-math + calendar attribution
  // ============================================================
  //
  // hello-world.txt.ots is anchored in Bitcoin block 358391. The verify
  // component does THREE external lookups for each anchored attestation:
  //   1. /api/block-height/<height>   → block hash
  //   2. /api/block/<hash>             → block merkle root + timestamp
  //   3. /api/block/<hash>/txid/<pos>  → calendar's anchor txid
  // Then ONE backend call:
  //   4. OrdpoolApiService.getOtsTx$(txid) → {calendar, ...} or null
  // We stub all four through jest.spyOn(globalThis, 'fetch') + the api
  // mock from makeComponent() so the test runs offline.

  describe('anchored receipt: merkle-math + calendar attribution', () => {

    // Realistic block 358391 facts (from mempool.space):
    const HELLO_BLOCK_HASH = '000000000000000010fe11a78dbef0ec3aabf7b3d12d62d6d8b54d8e75a25ffa';
    const HELLO_ANCHOR_TXID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    // The merkle root in the real receipt is fixed by the .ots bytes;
    // we use a placeholder here and have the block stub return the same
    // value so the match assertion passes. The components hex-reverses
    // the internal-byte-order root before comparing.
    let blockMerkleRoot: string;

    // jest.spyOn(globalThis, 'fetch') doesn't work in jsdom@20 because
    // fetch is a property on the global descriptor that doesn't satisfy
    // spyOn's "must be defined" check. We install a fresh mock fn each
    // time and restore the original in afterEach.
    let originalFetch: typeof globalThis.fetch | undefined;
    let installFetch: (impl: (url: string) => Promise<unknown>) => void;

    beforeEach(() => {
      originalFetch = (globalThis as { fetch?: typeof globalThis.fetch }).fetch;
      installFetch = (impl) => {
        (globalThis as { fetch: unknown }).fetch = jest.fn().mockImplementation(async (url: string) => impl(url));
      };
      installFetch(async (url) => {
        if (url.endsWith(`/api/block-height/358391`)) {
          return { ok: true, text: async () => HELLO_BLOCK_HASH };
        }
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}`)) {
          return { ok: true, json: async () => ({ merkle_root: blockMerkleRoot, timestamp: 1432817877 }) };
        }
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}/txid/1351`)) {
          return { ok: true, text: async () => HELLO_ANCHOR_TXID };
        }
        throw new Error(`unexpected fetch in test: ${url}`);
      });
    });
    afterEach(() => {
      if (originalFetch === undefined) delete (globalThis as { fetch?: unknown }).fetch;
      else (globalThis as { fetch: unknown }).fetch = originalFetch;
    });

    /** Run the .ots through the component, return the verified status. */
    async function verifyHelloWorld(): Promise<Extract<typeof comp.status, { kind: 'verified' }>> {
      const ots = makeFile('hello-world.txt.ots', b64ToUint8Array(HELLO_WORLD_OTS_B64));
      // First-time component handle to discover the on-chain merkle root
      // the receipt expects. We compute it once by letting the parser
      // run, then plug it into the block stub above.
      blockMerkleRoot = ''; // sentinel so first call falls to mismatch
      const { comp } = makeComponent();
      await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
      expect(comp.status.kind).toBe('verified');
      const verified = comp.status as Extract<typeof comp.status, { kind: 'verified' }>;
      // The expectedMerkleRoot field is the display-hex of the root the
      // receipt asserts is in the block. We feed that back to the block
      // stub for the second pass so we get match=true.
      blockMerkleRoot = verified.receipt.bitcoinAttestations[0].expectedMerkleRoot;
      return verified;
    }

    let comp: OtsVerifyComponent;
    // typing helper so verifyHelloWorld doesn't need to leak the type
    void comp;

    it('reset before the block is looked up: the page stays empty', async () => {
      const { comp, picker } = makeComponent();
      let open!: () => void;
      picker.pick.mockReturnValueOnce(new Promise((r) => { open = () => r([]); }));
      const checking = (comp as unknown as { handleFiles(f: File[]): Promise<void> })
        .handleFiles([makeFile('hello-world.txt.ots', b64ToUint8Array(HELLO_WORLD_OTS_B64))]);
      while (!picker.pick.mock.calls.length) await new Promise((r) => setTimeout(r));
      comp.reset();
      open();
      await checking;
      expect(comp.status).toEqual({ kind: 'idle' });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('populates merkle math + bounds on the BitcoinAttestationView', async () => {
      const v = await verifyHelloWorld();
      expect(v.receipt.bitcoinAttestations).toHaveLength(1);
      const a = v.receipt.bitcoinAttestations[0];
      expect(a.blockheight).toBe(358391);
      // From real parser output against the real fixture (cross-checked
      // against block 358391's tx_count=1433 in the parser spec).
      expect(a.math).not.toBeNull();
      expect(a.math!.hashRoundCount).toBe(25);
      expect(a.math!.proofPayloadBytes).toBe(558);
      expect(a.math!.calendar).toBeNull();              // pre-aggregation era
      expect(a.math!.bitcoin).not.toBeNull();
      expect(a.math!.bitcoin!.depth).toBe(11);
      expect(a.math!.bitcoin!.leafIndex).toBe(1351n);
      expect(a.math!.subtreeIndex).toBe(0);
      expect(a.math!.subtreeCount).toBe(1);

      // Bounds derived via estimatedBatchSize(depth):
      expect(a.calendarBatchBounds).toBeNull();
      expect(a.blockTxCountBounds).toEqual({ min: 1025n, max: 2048n });   // 2^10+1 .. 2^11
    });

    it('happy path: backend returns a calendar row → calendarNickname is surfaced', async () => {
      const { comp, api } = makeComponent();
      (api.getOtsTx$ as jest.Mock).mockReturnValue(of({
        calendar: 'alice',
        // The other fields aren't read by the component.
      } as any));
      const ots = makeFile('hello-world.txt.ots', b64ToUint8Array(HELLO_WORLD_OTS_B64));
      blockMerkleRoot = '';
      await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
      const v = comp.status as Extract<typeof comp.status, { kind: 'verified' }>;
      blockMerkleRoot = v.receipt.bitcoinAttestations[0].expectedMerkleRoot;

      // Re-verify with the now-known merkle root so attestation.match=true.
      comp.reset();
      await (comp as unknown as { handleFiles(f: File[]): Promise<void> }).handleFiles([ots]);
      const v2 = comp.status as Extract<typeof comp.status, { kind: 'verified' }>;
      expect(v2.receipt.bitcoinAttestations[0].calendarNickname).toBe('alice');
      // Verifies the lookup chain: anchor-txid fetched → api.getOtsTx$ called with it.
      expect(api.getOtsTx$).toHaveBeenCalledWith(HELLO_ANCHOR_TXID);
    });

    it('graceful fallback: backend returns null (foreign calendar) → calendarNickname stays null', async () => {
      // The default makeComponent mock already returns of(null).
      const v = await verifyHelloWorld();
      expect(v.receipt.bitcoinAttestations[0].calendarNickname).toBeNull();
    });

    it('graceful fallback: mempool block/<hash>/txid/<pos> fails → calendarNickname stays null', async () => {
      installFetch(async (url) => {
        if (url.endsWith(`/api/block-height/358391`)) return { ok: true, text: async () => HELLO_BLOCK_HASH };
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}`)) return { ok: true, json: async () => ({ merkle_root: blockMerkleRoot, timestamp: 1432817877 }) };
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}/txid/1351`)) return { ok: false, status: 404 };
        throw new Error(`unexpected fetch in test: ${url}`);
      });
      const v = await verifyHelloWorld();
      expect(v.receipt.bitcoinAttestations[0].calendarNickname).toBeNull();
    });

    it('graceful fallback: anchor-txid fetch network errors → never throws, calendarNickname stays null', async () => {
      installFetch(async (url) => {
        if (url.endsWith(`/api/block-height/358391`)) return { ok: true, text: async () => HELLO_BLOCK_HASH };
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}`)) return { ok: true, json: async () => ({ merkle_root: blockMerkleRoot, timestamp: 1432817877 }) };
        if (url.endsWith(`/api/block/${HELLO_BLOCK_HASH}/txid/1351`)) throw new Error('network down');
        throw new Error(`unexpected fetch in test: ${url}`);
      });
      const v = await verifyHelloWorld();
      expect(v.receipt.bitcoinAttestations[0].calendarNickname).toBeNull();
    });
  });
});
