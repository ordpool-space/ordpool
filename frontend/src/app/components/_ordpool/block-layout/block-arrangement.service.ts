import { inject, Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { StorageService } from '@app/services/storage.service';
import { OrdpoolPreference } from '@components/_ordpool/preferences/ordpool-preference';
import { BLOCK_ARRANGEMENTS, BlockArrangement, DEFAULT_BLOCK_ARRANGEMENT } from './block-arrangement';

/** The reader's block arrangement, one setting for every block view. */
export const BLOCK_ARRANGEMENT_PREFERENCE = new OrdpoolPreference<BlockArrangement>(
  'ordpool-block-arrangement-preference',
  BLOCK_ARRANGEMENTS,
  DEFAULT_BLOCK_ARRANGEMENT,
);

/**
 * How blocks are arranged in every view: projected and mined blocks, 2D and
 * 3D. A change applies to every open view at once.
 */
@Injectable({ providedIn: 'root' })
export class BlockArrangementService {
  private readonly storage = inject(StorageService);
  private readonly subject = new BehaviorSubject<BlockArrangement>(BLOCK_ARRANGEMENT_PREFERENCE.read(this.storage));

  readonly arrangement$: Observable<BlockArrangement> = this.subject.asObservable();

  get arrangement(): BlockArrangement {
    return this.subject.value;
  }

  set(arrangement: BlockArrangement): void {
    if (arrangement === this.subject.value) return;
    BLOCK_ARRANGEMENT_PREFERENCE.write(this.storage, arrangement);
    this.subject.next(arrangement);
  }
}
