import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { ParsedStamp } from 'ordpool-parser';

/**
 * Test cases:
 * https://ordpool.space/tx/516e62beeffb26fb37f8e95e809274e5bbde76eb75a28357f6bbcd4eedbfe8ca
 *   (a classic stamp: the Counterparty issuance is the first artifact, the
 *    stamp image the second)
 */
@Component({
  selector: 'app-stamp-viewer',
  templateUrl: './stamp-viewer.component.html',
  styleUrls: ['./stamp-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class StampViewerComponent {

  _parsed: ParsedStamp | undefined;
  dataUri: string | undefined;
  text: string | undefined;
  fileSize = 0;

  @Input() showDetails = false;

  @Input()
  set parsedStamp(p: ParsedStamp | undefined) {
    if (this._parsed?.uniqueId === p?.uniqueId) {
      return;
    }
    this._parsed = p;
    if (!p) {
      this.dataUri = undefined;
      this.text = undefined;
      this.fileSize = 0;
      return;
    }
    this.fileSize = p.getDataRaw().length;
    if (this.isText) {
      this.text = p.getContent();
      this.dataUri = undefined;
    } else {
      this.dataUri = p.getDataUri();
      this.text = undefined;
    }
  }

  get isImage(): boolean {
    return !!this._parsed?.contentType?.startsWith('image/');
  }

  get isText(): boolean {
    const ct = this._parsed?.contentType ?? '';
    return ct.startsWith('text/') || ct === 'image/svg+xml';
  }
}
