import { inject, Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { StorageService } from '@app/services/storage.service';
import { OrdpoolPreference } from '@components/_ordpool/preferences/ordpool-preference';
import { BLOCK_LAYOUTS, BlockLayoutKind, DEFAULT_BLOCK_LAYOUT } from './block-layout';

/** The reader's block layout, one setting for every block view. */
export const BLOCK_LAYOUT_PREFERENCE = new OrdpoolPreference<BlockLayoutKind>(
  'ordpool-block-layout-preference',
  BLOCK_LAYOUTS,
  DEFAULT_BLOCK_LAYOUT,
);

/**
 * How blocks are laid out in every view: projected and mined blocks, 2D and
 * 3D. A change applies to every open view at once.
 */
@Injectable({ providedIn: 'root' })
export class BlockLayoutService {
  private readonly storage = inject(StorageService);
  private readonly subject = new BehaviorSubject<BlockLayoutKind>(BLOCK_LAYOUT_PREFERENCE.read(this.storage));

  readonly layout$: Observable<BlockLayoutKind> = this.subject.asObservable();

  get layout(): BlockLayoutKind {
    return this.subject.value;
  }

  set(layout: BlockLayoutKind): void {
    if (layout === this.subject.value) return;
    BLOCK_LAYOUT_PREFERENCE.write(this.storage, layout);
    this.subject.next(layout);
  }
}
