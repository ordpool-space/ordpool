import { Component } from '@angular/core';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { EXPORT_COMMIT_WARNING } from 'ordpool-sdk';

export type PsbtExportOperation = 'cat21-mint' | 'inscription' | 'inscription-reveal';

/**
 * Export/paste dialog for watch-only (xpub) signing. Opened by
 * {@link PsbtExportPromptService} as the SDK's `promptForSignedPsbt` bridge:
 * the SDK hands us the unsigned PSBT, the user signs it in their own wallet
 * (Sparrow, Electrum, Coldcard, ...), and pastes the signed PSBT back. The
 * service resolves the mint's signing step with `activeModal.close(signed)`;
 * cancelling dismisses, which surfaces as a mint error.
 */
@Component({
  selector: 'app-psbt-export-prompt',
  templateUrl: './psbt-export-prompt.component.html',
  styleUrls: ['./psbt-export-prompt.component.scss'],
  standalone: false,
})
export class PsbtExportPromptComponent {

  /** Set imperatively by the opener before the modal renders. */
  unsigned: { base64: string; hex: string } = { base64: '', hex: '' };

  /** What the PSBT is for; the opener sets it. An inscription is two transactions: `inscription` is the first, `inscription-reveal` the second. */
  operation: PsbtExportOperation = 'inscription';

  /** What to watch out for while signing; a mint is one transaction and needs no word. */
  readonly warnings: Record<PsbtExportOperation, string | null> = {
    'cat21-mint': null,
    'inscription': EXPORT_COMMIT_WARNING,
    'inscription-reveal': 'Only sign it in your wallet, do not broadcast it there. This page sends both transactions together.',
  };

  /** Download filename. */
  get fileName(): string {
    return `${this.operation}-unsigned.psbt`;
  }

  signedPsbt = '';

  constructor(public activeModal: NgbActiveModal) {}

  /**
   * Offer the unsigned PSBT as a file for wallets that import from disk.
   *
   * A `.psbt` file is a BINARY container (magic bytes `0x70 0x73 0x62 0x74
   * 0xff` = "psbt\xff"). Wallets that import a `.psbt` from disk read those
   * raw bytes and reject a file that holds the base64 TEXT instead. Decode
   * the base64 to its bytes here so the download is a real binary PSBT. The
   * copy-to-clipboard path stays base64, the text form wallets paste.
   */
  download(): void {
    const binary = atob(this.unsigned.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  submit(): void {
    const signed = this.signedPsbt.trim();
    if (signed) {
      this.activeModal.close(signed);
    }
  }
}
