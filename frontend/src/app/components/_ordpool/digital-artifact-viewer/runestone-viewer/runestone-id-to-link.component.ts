import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { catchError, Observable, of } from 'rxjs';

import { OrdApiRune, OrdApiService } from '../../../../services/ordinals/ord-api.service';

@Component({
  selector: 'app-runestone-id-to-link',
  templateUrl: './runestone-id-to-link.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RunestoneIdToLinkComponent {

  ordApiService = inject(OrdApiService);

  _block: number | bigint;
  _tx: number;

  /**
   * `rune` is the rune, `null` when ord says no rune has the id, `undefined`
   * when ord did not answer: then the id is shown as is, never a loader that
   * waits forever. The outer `undefined` is loading.
   */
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
