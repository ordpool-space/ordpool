import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { catchError, Observable, of } from 'rxjs';

import { OrdApiRune, OrdApiService } from '../../../../services/ordinals/ord-api.service';

/* jscpd:ignore-start -- deliberately parallel ordpool artifact-viewer component: the
   rune-id setter and uncommon-goods guard mirror runestone-id-to-link by design (same
   input contract, different render: text vs link). Marked, not merged. */
@Component({
  selector: 'app-runestone-id-to-text',
  templateUrl: './runestone-id-to-text.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RunestoneIdToTextComponent {

  zeroWidthSpace = '\u200B';
  runesSpacer = '•';

  ordApiService = inject(OrdApiService);

  _block: number | bigint;
  _tx: number;

  /** As in RunestoneIdToLinkComponent: `rune` null is no such rune, undefined is no answer from ord. */
  runeLookup$: Observable<{ rune: OrdApiRune | null | undefined } | undefined> = of(undefined);

  @Input() showDetails = false;

  @Input()
  public set runeId(id : { block: number | bigint, tx: number} | string | undefined) {

    if (!id) {
      this.runeLookup$ = of(undefined);
      return;
    }

    const { block, tx } = OrdApiService.splitRuneId(id);

    // early exit if setter is called multiple times (don't remove!)
    if (this._block === block && this._tx === tx) {
      return;
    }

    this._block = block;
    this._tx = tx;

    if (this.isUncommonGoods) {
      this.runeLookup$ = of(undefined);
      return;
    }

    this.runeLookup$ = this.ordApiService.getRuneLookup(block, tx).pipe(catchError(() => of({ rune: undefined })));
  }

  get isUncommonGoods() {
    return OrdApiService.isUncommonGoods(this._block, this._tx);
  }
}
/* jscpd:ignore-end */
