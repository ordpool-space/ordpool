import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { ParsedSrc20 } from 'ordpool-parser';

/**
 * Test cases:
 * https://ordpool.space/tx/50aeb77245a9483a5b077e4e7506c331dc2f628c22046e7d2b4c6ad6c6236ae1
 * https://ordpool.space/tx/5ba7f995341b9eb70c0cec4f893912f1d853d25d43ade4d3d7739d43bda85a87
 * https://ordpool.space/tx/bca22c3f97de8ff26979f2a2ce188dc19300881ac1721843d0850956e3be95eb
 * 
 * Block 831802, which holds a lot BRC-20 trio mints:
 * https://ordpool.space/block/0000000000000000000221fd1ba086a7672e3e5a18ac5a4efc9f0cff0a78fe86
 */
@Component({
  selector: 'app-src20-viewer',
  templateUrl: './src20-viewer.component.html',
  styleUrls: ['./src20-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class Src20ViewerComponent {

  private _src20: ParsedSrc20 | undefined;

  /** The transaction carrying the operation. */
  get transactionId(): string | undefined {
    return this._src20?.transactionId;
  }
  public json: string | undefined = undefined;

  @Input() showDetails = false;

  @Input()
  public set parsedSrc20(parsedSrc20: ParsedSrc20 | undefined) {

    // early exit if setter is called multiple times (don't remove!)
    if (this._src20?.uniqueId === parsedSrc20?.uniqueId) {
      return;
    }

    this._src20 = parsedSrc20;

    if (parsedSrc20) {
      this.json = parsedSrc20.getContent();
      return;
    }

    this.json = undefined;
  }
}
