import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, TemplateRef, ViewChild } from '@angular/core';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import {
  collectBitcoinAttestations,
  computeMerkleMath,
  estimatedBatchSize,
  MerkleMath,
  OtsAttestation,
  errString,
  looksLikeOts,
  parseOtsFile,
  sha256Stream,
} from 'ordpool-parser';
import { environment } from '@environments/environment';

import { firstValueFrom } from 'rxjs';

import { OrdpoolApiService } from '../../../services/ordinals/ordpool-api.service';
import { OtsCalendarPickerService } from './ots-calendar-picker.service';
import { BitcoinAttestationCheck, checkBitcoinAttestation } from './ots-proof-check';
import { hexEncode } from './ots-store.service';

/*
Test cases:
- Drop a real .ots: parses, fetches each Bitcoin attestation's block, shows
  Valid/Mismatch verdict, plus a sub-zone "drop the original file to confirm".
- Drop a real .ots and the original file together: hashes the file in the
  browser, compares to the .ots-recorded fileHash, gives a definitive
  verdict ("✓ this file existed by block N" / "✗ receipt is for a different
  file").
- Drop just a regular file (no .ots): friendly error explaining what's
  missing.
- Drop a corrupt or empty file: shows a clear error.
*/


interface BitcoinAttestationView extends BitcoinAttestationCheck {
  /** Structural facts about the OTS proof path. */
  math: MerkleMath | null;
  /** Bounds on the calendar-tree batch size, derived from
   *  `math.calendar.depth`. Null when no calendar tree. */
  calendarBatchBounds: { min: bigint; max: bigint } | null;
  /** Bounds on the Bitcoin block's tx count, derived from
   *  `math.bitcoin.depth`. */
  blockTxCountBounds: { min: bigint; max: bigint } | null;
  /** Calendar nickname for this anchor, recovered when the verified
   *  receipt matches one of the user's own pending stamps in local
   *  storage. Null when the receipt is foreign (no matching local
   *  stamp record) -- in that case we fall back to "Anchor #N of M"
   *  in the UI using `subtreeIndex` + `subtreeCount`. */
  calendarNickname: string | null;
}

interface ReceiptView {
  fileHashAlgo: string;
  fileHashHex: string;
  bitcoinAttestations: BitcoinAttestationView[];
  pendingCalendars: string[];
  litecoinHeights: number[];
  ethereumHeights: number[];
  unknownAttestations: number;
}

interface FileMatchView {
  yourFileHashHex: string;
  matchesReceipt: boolean;
  filename: string;
}

type Status =
  | { kind: 'idle' }
  | { kind: 'busy'; message: string }
  | { kind: 'verified'; receipt: ReceiptView; fileMatch: FileMatchView | null }
  | { kind: 'awaiting-receipt'; filename: string }   // user dropped the file first
  | { kind: 'error'; message: string };

/* jscpd:ignore-start -- deliberately parallel ordpool OTS component: ots-verify mirrors
   ots-stamp's cached-file / nickname-map plumbing by design (stamp and verify are the two
   halves of the same OpenTimestamps flow, kept as separate components). Marked, not merged. */
@Component({
  selector: 'app-ots-verify',
  templateUrl: './ots-verify.component.html',
  styleUrls: ['./ots-verify.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class OtsVerifyComponent {

  private cdr = inject(ChangeDetectorRef);
  private picker = inject(OtsCalendarPickerService);
  private api = inject(OrdpoolApiService);
  private modalService = inject(NgbModal);
  private apiBase = environment.apiBaseUrl || '';

  @ViewChild('cancelConfirm') cancelConfirmTemplate!: TemplateRef<unknown>;

  status: Status = { kind: 'idle' };
  isDragging = false;

  /**
   * Number of the newest drop. The dropzone stays open while a check runs, so
   * a later drop or a reset can overtake it. Every check compares its own
   * number after each wait and writes nothing once it is no longer the newest.
   */
  private newestRun = 0;

  /** The verified receipt a follow-up file drop is compared with. */
  private lastReceipt: ReceiptView | null = null;
  /**
   * The receipt or the file the running check works on. The other half of the
   * pair, dropped meanwhile, starts a new check with both, so the first half
   * is not lost.
   */
  private openReceipt: Uint8Array | null = null;
  private openFile: File | null = null;
  // Cache a file's hash when it's dropped BEFORE a receipt -- the next
  // .ots drop will then complete the match automatically. Both arrival
  // orders (file→receipt and receipt→file) end in the same verdict.
  private cachedFile: { hashHex: string; filename: string } | null = null;
  private knownNicknameByUri = new Map<string, string>();

  onDragOver(ev: DragEvent): void {
    ev.preventDefault();
    if (!this.isDragging) {
      this.isDragging = true;
      this.cdr.markForCheck();
    }
  }

  onDragLeave(ev: DragEvent): void {
    ev.preventDefault();
    this.isDragging = false;
    this.cdr.markForCheck();
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.isDragging = false;
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (files.length) this.handleFiles(files);
  }

  onPick(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length) this.handleFiles(files);
    input.value = '';
  }

  reset(): void {
    this.newestRun++;
    this.lastReceipt = null;
    this.cachedFile = null;
    this.openReceipt = null;
    this.openFile = null;
    this.show({ kind: 'idle' });
  }

  private show(status: Status): void {
    this.status = status;
    this.cdr.markForCheck();
  }

  /** Pop a confirmation modal before discarding a hashed-but-unmatched
   *  file. Reuses the wallet-connect NgbModal pattern. */
  confirmCancelAwaiting(): void {
    const ref = this.modalService.open(this.cancelConfirmTemplate, { centered: true });
    ref.result.then(result => {
      if (result === 'discard') this.reset();
    }, () => { /* dismissed -- keep waiting */ });
  }

  private async handleFiles(files: File[]): Promise<void> {
    const run = ++this.newestRun;
    const openReceipt = this.openReceipt;
    const openFile = this.openFile;
    this.openReceipt = null;
    this.openFile = null;
    try {
      // Categorise by magic-bytes sniff. We only need the first 32 bytes of
      // each file to identify a .ots; the data file stays as a streaming
      // File handle so big-file hashing later doesn't allocate a heap copy.
      const ots: Uint8Array[] = [];
      const data: File[] = [];
      for (const f of files) {
        const head = new Uint8Array(await f.slice(0, 32).arrayBuffer());
        if (looksLikeOts(head)) {
          // .ots receipts are tiny (a few hundred bytes typically). Reading
          // the whole thing into memory is fine.
          ots.push(new Uint8Array(await f.arrayBuffer()));
        } else {
          data.push(f);
        }
      }
      if (run !== this.newestRun) return;

      if (ots.length > 1) {
        this.show({ kind: 'error', message: 'Drop one .ots receipt at a time.' });
        return;
      }
      if (data.length === 1 && ots.length === 0) {
        if (this.lastReceipt) {
          // Receipt already verified, second drop is the match step.
          await this.runFileMatch(run, data[0], this.lastReceipt);
          return;
        }
        if (!openReceipt) {
          // No receipt yet: hash the file and hold it. When the user
          // drops the .ots next, verifyOts() will pick the cached hash
          // up and produce a match verdict in one go.
          await this.hashFileAndWaitForReceipt(run, data[0]);
          return;
        }
        ots.push(openReceipt);
      }
      if (ots.length === 1) {
        if (data.length === 0 && openFile) data.push(openFile);
        this.openReceipt = ots[0];
        const receipt = await this.verifyOts(run, ots[0]);
        // If a data file was dropped alongside, run the match step too.
        if (receipt && data.length === 1) await this.runFileMatch(run, data[0], receipt);
        return;
      }
      this.show({ kind: 'error', message: 'Drop a .ots receipt to verify.' });
    } catch (e) {
      if (run !== this.newestRun) return;
      this.openReceipt = null;
      this.openFile = null;
      const msg = errString(e);
      // The receipt uses an op the parser cannot evaluate. Educate the user
      // instead of dumping the raw error.
      this.show({
        kind: 'error',
        message: /not yet implemented|KECCAK256|RIPEMD160/i.test(msg)
          ? 'This receipt uses ops ordpool cannot evaluate. For such a receipt use the official `ots` CLI.'
          : msg,
      });
    }
  }

  /** File-before-receipt path: hash the file and wait. The next .ots
   *  drop will see `cachedFile` and produce the match verdict. */
  private async hashFileAndWaitForReceipt(run: number, file: File): Promise<void> {
    this.openFile = file;
    this.show({ kind: 'busy', message: 'Hashing your file (stays in your browser)…' });
    const digest = await sha256Stream(file);
    if (run !== this.newestRun) return;
    this.openFile = null;
    this.cachedFile = { hashHex: hexEncode(digest), filename: file.name };
    this.show({ kind: 'awaiting-receipt', filename: file.name });
  }

  /** Returns the verified receipt, or null when a later drop overtook this check. */
  private async verifyOts(run: number, bytes: Uint8Array): Promise<ReceiptView | null> {
    this.lastReceipt = null;
    this.show({ kind: 'busy', message: 'Parsing the .ots receipt…' });

    if (this.knownNicknameByUri.size === 0) {
      try {
        for (const c of await this.picker.pick()) this.knownNicknameByUri.set(c.url, c.nickname);
      } catch { /* picker has its own fallback */ }
    }

    const parsed = await parseOtsFile(bytes);
    const bitcoinAtts = collectBitcoinAttestations(parsed);
    // computeMerkleMath walks the same tree in the same order as
    // collectBitcoinAttestations, so the i-th entry of each lines up.
    const merkleMathByIndex = computeMerkleMath(parsed);

    const pendingCalendars: string[] = [];
    const litecoinHeights: number[] = [];
    const ethereumHeights: number[] = [];
    let unknown = 0;
    const visit = (node: { attestations: OtsAttestation[]; children: any[] }) => {
      for (const a of node.attestations) {
        if (a.kind === 'pending')         pendingCalendars.push(a.uri);
        else if (a.kind === 'litecoin')   litecoinHeights.push(a.height);
        else if (a.kind === 'ethereum')   ethereumHeights.push(a.height);
        else if (a.kind === 'unknown')    unknown++;
      }
      for (const c of node.children) visit(c.node);
    };
    visit(parsed.root);

    const view: BitcoinAttestationView[] = [];
    for (let i = 0; i < bitcoinAtts.length; i++) {
      const a = bitcoinAtts[i];
      if (run !== this.newestRun) return null;
      this.show({ kind: 'busy', message: `Looking up Bitcoin block ${a.blockheight}…` });
      const att = await checkBitcoinAttestation(this.apiBase, a);
      const math = merkleMathByIndex[i] ?? null;
      // Resolve calendar identity via our indexer when possible: the
      // bitcoin attestation tells us the block; math.bitcoin.leafIndex
      // tells us the calendar's anchor tx position within that block;
      // /ots/tx/:txid on our backend maps that tx to a calendar
      // nickname. When the backend has no row (foreign calendar, not
      // indexed yet, or a fixture that predates our indexer's start
      // block) we silently fall back to position-based labeling in the
      // UI -- never breaks the verify panel.
      const calendarNickname = await this.lookupCalendarFromAnchor(att.blockHash, math?.bitcoin?.leafIndex);
      view.push({
        ...att,
        math,
        calendarBatchBounds: math?.calendar ? estimatedBatchSize(math.calendar.depth) : null,
        blockTxCountBounds: math?.bitcoin ? estimatedBatchSize(math.bitcoin.depth) : null,
        calendarNickname,
      });
    }

    if (run !== this.newestRun) return null;
    const receipt: ReceiptView = {
      fileHashAlgo: parsed.fileHashAlgo,
      fileHashHex: hexEncode(parsed.fileHash),
      bitcoinAttestations: view,
      pendingCalendars,
      litecoinHeights,
      ethereumHeights,
      unknownAttestations: unknown,
    };
    this.openReceipt = null;
    this.lastReceipt = receipt;

    // If the user dropped the original file BEFORE the receipt, we
    // already hashed it. Resolve the match in the same status flip
    // (one verdict screen, no intermediate empty-fileMatch view).
    const fileMatch: FileMatchView | null = this.cachedFile
      ? {
          yourFileHashHex: this.cachedFile.hashHex,
          matchesReceipt: this.cachedFile.hashHex === receipt.fileHashHex,
          filename: this.cachedFile.filename,
        }
      : null;

    // Single-use: a pre-dropped file resolves exactly one receipt. Clear it so
    // a later independent .ots verify (no fresh file drop) can't reuse the
    // stale file and render a false 'different file' mismatch.
    this.cachedFile = null;

    this.show({ kind: 'verified', receipt, fileMatch });
    return receipt;
  }

  /** Compares a file with exactly the receipt that is shown beside the verdict. */
  private async runFileMatch(run: number, file: File, receipt: ReceiptView): Promise<void> {
    this.show({ kind: 'busy', message: 'Hashing your file (stays in your browser)…' });
    // Streaming SHA-256 -- handles arbitrarily large files without
    // materialising them as a single ArrayBuffer.
    const yourFileHashHex = hexEncode(await sha256Stream(file));
    if (run !== this.newestRun) return;
    this.show({
      kind: 'verified',
      receipt,
      fileMatch: { yourFileHashHex, matchesReceipt: yourFileHashHex === receipt.fileHashHex, filename: file.name },
    });
  }

  /** Best-effort: identify the calendar that anchored a confirmed
   *  Bitcoin attestation. The merkle-math gives us the anchor tx's
   *  position in the block; mempool's /api/block/<hash>/txid/<pos>
   *  resolves position → txid; our /ots/tx/:txid backend returns the
   *  calendar nickname for known anchor txs. Any step that fails
   *  returns null and the caller renders a position-based fallback. */
  private async lookupCalendarFromAnchor(
    blockHash: string | null,
    anchorTxPosition: bigint | undefined,
  ): Promise<string | null> {
    if (!blockHash || anchorTxPosition === undefined) return null;
    try {
      const resp = await fetch(`${this.apiBase}/api/block/${blockHash}/txid/${anchorTxPosition}`);
      if (!resp.ok) return null;
      const txid = (await resp.text()).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(txid)) return null;
      const row = await firstValueFrom(this.api.getOtsTx$(txid));
      return row?.calendar ?? null;
    } catch {
      return null;
    }
  }

  pendingCalendarsLabel(uris: string[]): string {
    return uris.map(u => this.knownNicknameByUri.get(u.replace(/\/+$/, ''))
      ?? (() => { try { return new URL(u).hostname.split('.')[0]; } catch { return u; } })()
    ).join(', ');
  }
}
/* jscpd:ignore-end */
